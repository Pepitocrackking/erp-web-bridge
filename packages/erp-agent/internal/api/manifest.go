package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/update"
)

// Manifest consulta la última release publicada para la plataforma (GET /v1/agent/manifest).
// Devuelve nil si no hay ninguna. Solo informa: quien decide si instalarla (y verifica su firma)
// es el paquete update.
func (c *Client) Manifest(ctx context.Context, platform, current string) (*update.Release, error) {
	q := url.Values{"platform": {platform}}
	if current != "" {
		q.Set("current", current)
	}
	raw, err := c.do(ctx, http.MethodGet, "/v1/agent/manifest?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	var res struct {
		Release *update.Release `json:"release"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, &Error{Status: 0, Message: "manifiesto ilegible: " + err.Error(), Err: err}
	}
	return res.Release, nil
}
