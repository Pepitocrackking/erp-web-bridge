// Package odoo implementa erp.Adapter y erp.OrderWriter para Odoo (JSON-RPC, /jsonrpc).
//
// Los nombres de modelos y campos NO están en el código: se leen del archivo de mapeo YAML
// (infra/odoo-sandbox/mapping.odoo.yaml), porque cambian entre versiones y con módulos de terceros.
//
// Cero riesgo contable, tres capas (igual que Saint):
//  1. Lista blanca (guard.go): el cliente solo ejecuta lecturas y UN `create` sobre el modelo del
//     presupuesto, con campos y renglones acotados y sin estado. No hay ningún camino para `write`,
//     `unlink` ni para métodos de acción (`action_confirm`, `action_post`...).
//  2. Usuario restringido de Odoo + verificación en vivo (permissions.go): con un usuario que pueda
//     escribir en facturas, productos, clientes o inventario el agente se niega a escribir pedidos.
//  3. Pruebas de aislamiento (isolation_test.go).
package odoo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// RPCError es un error devuelto por Odoo (cuerpo `error` del JSON-RPC).
type RPCError struct {
	Name    string // p. ej. odoo.exceptions.AccessDenied, odoo.exceptions.UserError
	Message string
}

func (e *RPCError) Error() string {
	if e.Name == "" {
		return "odoo: " + e.Message
	}
	return "odoo: " + e.Message + " (" + e.Name + ")"
}

func (e *RPCError) is(suffix string) bool { return strings.HasSuffix(e.Name, suffix) }

// Client habla JSON-RPC con un Odoo. Sirve para varias goroutines.
type Client struct {
	URL    string // p. ej. https://odoo.midominio.com (sin /jsonrpc)
	DB     string
	Login  string
	Secret string // contraseña o clave API del usuario del agente
	HTTP   *http.Client
	Guard  *Guard // obligatoria: sin ella no se ejecuta nada

	mu  sync.Mutex
	uid int
}

// NewClient crea el cliente. El tiempo máximo de cada petición es 60 s.
func NewClient(url, db, login, secret string, g *Guard) *Client {
	return &Client{
		URL: strings.TrimRight(url, "/"), DB: db, Login: login, Secret: secret, Guard: g,
		HTTP: &http.Client{Timeout: 60 * time.Second},
	}
}

type rpcRequest struct {
	JSONRPC string `json:"jsonrpc"`
	Method  string `json:"method"`
	ID      int    `json:"id"`
	Params  struct {
		Service string `json:"service"`
		Method  string `json:"method"`
		Args    []any  `json:"args"`
	} `json:"params"`
}

type rpcResponse struct {
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Message string `json:"message"`
		Data    struct {
			Name    string `json:"name"`
			Message string `json:"message"`
		} `json:"data"`
	} `json:"error"`
}

// raw envía una llamada JSON-RPC. No pasa por la lista blanca: es privada del paquete y solo la usan
// el inicio de sesión (common.login) y Execute (que sí la aplica).
func (c *Client) raw(ctx context.Context, service, method string, args []any) (json.RawMessage, error) {
	var rq rpcRequest
	rq.JSONRPC, rq.Method, rq.ID = "2.0", "call", 1
	rq.Params.Service, rq.Params.Method, rq.Params.Args = service, method, args
	body, err := json.Marshal(rq)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL+"/jsonrpc", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("odoo: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err != nil {
		return nil, fmt.Errorf("odoo: leyendo la respuesta: %w", err)
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("odoo: HTTP %d", res.StatusCode)
	}
	var rs rpcResponse
	if err := json.Unmarshal(data, &rs); err != nil {
		return nil, fmt.Errorf("odoo: respuesta que no es JSON-RPC: %w", err)
	}
	if rs.Error != nil {
		msg := rs.Error.Data.Message
		if msg == "" {
			msg = rs.Error.Message
		}
		return nil, &RPCError{Name: rs.Error.Data.Name, Message: firstLine(msg)}
	}
	return rs.Result, nil
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i > 0 {
		s = s[:i]
	}
	return s
}

// ErrBadCredentials: Odoo no aceptó el usuario o la contraseña.
var ErrBadCredentials = errors.New("odoo: usuario o contraseña (clave API) rechazados")

func (c *Client) ensureUID(ctx context.Context) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.uid != 0 {
		return c.uid, nil
	}
	res, err := c.raw(ctx, "common", "login", []any{c.DB, c.Login, c.Secret})
	if err != nil {
		return 0, err
	}
	var uid int
	if err := json.Unmarshal(res, &uid); err != nil || uid == 0 { // Odoo devuelve false si no coincide
		return 0, ErrBadCredentials
	}
	c.uid = uid
	return uid, nil
}

func (c *Client) forgetUID() {
	c.mu.Lock()
	c.uid = 0
	c.mu.Unlock()
}

// Execute ejecuta execute_kw tras pasar la lista blanca. Si Odoo responde AccessDenied (sesión o clave
// cambiadas) vuelve a iniciar sesión y lo reintenta una vez.
func (c *Client) Execute(ctx context.Context, model, method string, args []any, kwargs map[string]any) (json.RawMessage, error) {
	if c.Guard == nil {
		return nil, errors.New("odoo: cliente sin lista blanca")
	}
	if err := c.Guard.Check(model, method, args); err != nil {
		return nil, err
	}
	if kwargs == nil {
		kwargs = map[string]any{}
	}
	for attempt := 0; ; attempt++ {
		uid, err := c.ensureUID(ctx)
		if err != nil {
			return nil, err
		}
		res, err := c.raw(ctx, "object", "execute_kw", []any{c.DB, uid, c.Secret, model, method, args, kwargs})
		var re *RPCError
		if attempt == 0 && errors.As(err, &re) && re.is("AccessDenied") {
			c.forgetUID()
			continue
		}
		return res, err
	}
}

// Version devuelve la versión de Odoo (para el registro y las pruebas). No requiere sesión.
func (c *Client) Version(ctx context.Context) (string, error) {
	res, err := c.raw(ctx, "common", "version", []any{})
	if err != nil {
		return "", err
	}
	var v struct {
		ServerVersion string `json:"server_version"`
	}
	if err := json.Unmarshal(res, &v); err != nil {
		return "", err
	}
	return v.ServerVersion, nil
}

// searchRead es el atajo de lectura que usan el adaptador y las validaciones de pedidos.
func (c *Client) searchRead(ctx context.Context, model string, domain []any, fields []string, limit, offset int, order string) ([]map[string]any, error) {
	kw := map[string]any{
		"fields":  fields,
		"context": map[string]any{"active_test": false}, // los archivados también: el contrato lleva Active=false
	}
	if limit > 0 {
		kw["limit"] = limit
		kw["offset"] = offset
	}
	if order != "" {
		kw["order"] = order
	}
	if domain == nil {
		domain = []any{}
	}
	res, err := c.Execute(ctx, model, "search_read", []any{domain}, kw)
	if err != nil {
		return nil, err
	}
	var rows []map[string]any
	if err := json.Unmarshal(res, &rows); err != nil {
		return nil, fmt.Errorf("odoo: search_read de %s: %w", model, err)
	}
	return rows, nil
}
