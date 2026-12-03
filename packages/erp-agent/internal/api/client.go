// Package api es el cliente HTTPS del agente hacia la API de la nube. Solo
// hace conexiones salientes (el agente nunca abre puertos).
package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/store"
)

// Class dice qué hacer ante un error.
type Class int

const (
	// Retry: red caída, 5xx, 408 o 429. Se reintenta el MISMO lote con backoff.
	Retry Class = iota
	// Invalid: la API rechazó el lote (400, 413, 422): reenviarlo igual no sirve. Se descarta.
	Invalid
	// Conflict: 409, reconciliación incompleta. Se descarta la reconciliación y se replanifica.
	Conflict
	// Auth: 401/403, clave falsa u organización inactiva. Es configuración: el lote se conserva.
	Auth
)

// Error es una respuesta de error de la API (o un fallo de red si Status == 0).
type Error struct {
	Status     int
	Message    string
	RetryAfter time.Duration // de la cabecera Retry-After (429), si vino
	Err        error         // causa de red, si la hay
}

func (e *Error) Error() string {
	if e.Status == 0 {
		return "api: sin conexión: " + e.Message
	}
	return fmt.Sprintf("api: HTTP %d: %s", e.Status, e.Message)
}

func (e *Error) Unwrap() error { return e.Err }

// Class clasifica el error.
func (e *Error) Class() Class {
	switch {
	case e.Status == 0, e.Status >= 500, e.Status == http.StatusRequestTimeout, e.Status == http.StatusTooManyRequests:
		return Retry
	case e.Status == http.StatusConflict:
		return Conflict
	case e.Status == http.StatusUnauthorized, e.Status == http.StatusForbidden:
		return Auth
	default: // 400, 404, 413, 422...
		return Invalid
	}
}

// Classify devuelve la clase de cualquier error. Los que no son de la API
// (p. ej. un contexto cancelado) se tratan como reintentables.
func Classify(err error) Class {
	var ae *Error
	if errors.As(err, &ae) {
		return ae.Class()
	}
	return Retry
}

// Result es la respuesta 200 de POST /v1/sync/*.
type Result struct {
	BatchID     string `json:"batch_id"`
	Duplicate   bool   `json:"duplicate"`
	Received    int    `json:"received"`
	Inserted    *int   `json:"inserted"`
	Updated     *int   `json:"updated"`
	Unchanged   *int   `json:"unchanged"`
	Deactivated *int   `json:"deactivated"`
}

// Client habla con la API. La organización sale de la APIKey: nunca se manda org_id.
type Client struct {
	BaseURL      string // p. ej. https://api.midominio.com
	APIKey       string
	AgentVersion string
	HTTP         *http.Client
}

// New crea un cliente con un timeout razonable.
func New(baseURL, apiKey, agentVersion string) *Client {
	return &Client{
		BaseURL:      strings.TrimRight(baseURL, "/"),
		APIKey:       apiKey,
		AgentVersion: agentVersion,
		HTTP:         &http.Client{Timeout: 60 * time.Second},
	}
}

// SendBatch envía el cuerpo EXACTO de un lote. Reenviar el mismo cuerpo (mismo
// batch_id) es seguro: la API responde duplicate=true sin repetir el trabajo.
func (c *Client) SendBatch(ctx context.Context, kind string, body []byte) (*Result, error) {
	var path string
	switch kind {
	case store.KindProducts:
		path = "/v1/sync/products"
	case store.KindCustomers:
		path = "/v1/sync/customers"
	default:
		return nil, &Error{Status: http.StatusBadRequest, Message: "tipo de lote desconocido: " + kind}
	}
	raw, err := c.post(ctx, path, body)
	if err != nil {
		return nil, err
	}
	var res Result
	if err := json.Unmarshal(raw, &res); err != nil {
		// 200 con cuerpo ilegible: la API pudo procesarlo; reenviar es seguro (idempotente).
		return nil, &Error{Status: 0, Message: "respuesta ilegible: " + err.Error(), Err: err}
	}
	return &res, nil
}

// Heartbeat avisa a la API que el agente está vivo. queueDepth, lastError y updateNote son opcionales
// (updateNote es el estado de la actualización automática para el panel).
func (c *Client) Heartbeat(ctx context.Context, queueDepth int, lastError, updateNote string) error {
	m := map[string]any{"agent_version": c.AgentVersion, "queue_depth": queueDepth}
	if lastError != "" {
		if len(lastError) > 500 {
			lastError = lastError[:500]
		}
		m["last_error"] = lastError
	}
	if updateNote != "" {
		if len(updateNote) > 300 {
			updateNote = updateNote[:300]
		}
		m["update_note"] = updateNote
	}
	b, _ := json.Marshal(m)
	_, err := c.post(ctx, "/v1/agent/heartbeat", b)
	return err
}

func (c *Client) post(ctx context.Context, path string, body []byte) ([]byte, error) {
	return c.do(ctx, http.MethodPost, path, body)
}

// do hace una petición saliente y devuelve el cuerpo de una respuesta 2xx; el resto, un *Error.
func (c *Client) do(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, rd)
	if err != nil {
		return nil, &Error{Status: http.StatusBadRequest, Message: err.Error(), Err: err}
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("x-api-key", c.APIKey)
	req.Header.Set("User-Agent", "erp-agent/"+c.AgentVersion)

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, &Error{Status: 0, Message: err.Error(), Err: err}
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, &Error{Status: 0, Message: "leyendo la respuesta: " + err.Error(), Err: err}
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return raw, nil
	}
	return nil, &Error{
		Status:     resp.StatusCode,
		Message:    errorMessage(raw),
		RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After")),
	}
}

// errorMessage extrae "message" del cuerpo de error de Nest (string o lista).
func errorMessage(raw []byte) string {
	var e struct {
		Message any `json:"message"`
	}
	if json.Unmarshal(raw, &e) == nil {
		switch m := e.Message.(type) {
		case string:
			return m
		case []any:
			parts := make([]string, 0, len(m))
			for _, p := range m {
				parts = append(parts, fmt.Sprint(p))
			}
			return strings.Join(parts, "; ")
		}
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 300 {
		s = s[:300]
	}
	return s
}

// parseRetryAfter acepta segundos (lo que manda la API) o una fecha HTTP.
func parseRetryAfter(v string) time.Duration {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	if secs, err := strconv.Atoi(v); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	if t, err := http.ParseTime(v); err == nil {
		if d := time.Until(t); d > 0 {
			return d
		}
	}
	return 0
}

// AgentStatus es lo que la nube sabe del agente de la organización de la clave (GET /v1/agent/status).
type AgentStatus struct {
	ServerTime      time.Time
	AgentVersion    string
	LastHeartbeatAt *time.Time
	LastSyncAt      *time.Time
}

// Status pregunta a la API por el último latido y la última sincronización. Una API anterior a esta ruta responde 404: quien
// llama lo trata como «no se puede confirmar», no como un error de configuración.
func (c *Client) Status(ctx context.Context) (*AgentStatus, error) {
	raw, err := c.do(ctx, http.MethodGet, "/v1/agent/status", nil)
	if err != nil {
		return nil, err
	}
	var r struct {
		ServerTime      time.Time  `json:"server_time"`
		AgentVersion    *string    `json:"agent_version"`
		LastHeartbeatAt *time.Time `json:"last_heartbeat_at"`
		LastSyncAt      *time.Time `json:"last_sync_at"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, &Error{Status: 0, Message: "respuesta de estado ilegible: " + err.Error(), Err: err}
	}
	st := &AgentStatus{ServerTime: r.ServerTime, LastHeartbeatAt: r.LastHeartbeatAt, LastSyncAt: r.LastSyncAt}
	if r.AgentVersion != nil {
		st.AgentVersion = *r.AgentVersion
	}
	return st, nil
}

// IsNotFound dice si err es un 404 de la API (una API que aún no tiene la ruta).
func IsNotFound(err error) bool {
	var ae *Error
	return errors.As(err, &ae) && ae.Status == http.StatusNotFound
}
