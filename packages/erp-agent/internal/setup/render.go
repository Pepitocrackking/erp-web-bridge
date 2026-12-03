package setup

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/config"
	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

// yq escribe un texto como escalar YAML entre comillas dobles (un string JSON es YAML válido): cualquier carácter
// especial de una clave o una contraseña queda bien escapado.
func yq(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// Render genera el contenido de agent.yaml. El mapeo se referencia por su nombre dentro de la carpeta de instalación.
// Lo escrito se vuelve a leer con config.Parse: lo que no cargue no se devuelve.
func Render(a Answers, now time.Time) ([]byte, error) {
	var b strings.Builder
	fmt.Fprintf(&b, "# Generado por `erp-agent setup` el %s. Puedes editarlo; los secretos se cifran al instalar el servicio.\n", now.Format("2006-01-02"))
	b.WriteString("api:\n")
	fmt.Fprintf(&b, "  url: %s\n  api_key: %s\n", yq(a.APIURL), yq(a.APIKey))
	b.WriteString("erp:\n")
	fmt.Fprintf(&b, "  type: %s\n", a.ERPType)
	switch a.ERPType {
	case erp.TypeSaint:
		fmt.Fprintf(&b, "  saint:\n    dsn: %s\n    mapping_file: %s\n", yq(a.SaintDSN()), yq(a.MappingFileName()))
	case erp.TypeChrystal:
		fmt.Fprintf(&b, "  chrystal:\n    dsn: %s\n    mapping_file: %s\n", yq(a.ChrystalDSN()), yq(a.MappingFileName()))
	case erp.TypeOdoo:
		fmt.Fprintf(&b, "  odoo:\n    url: %s\n    database: %s\n    login: %s\n    password: %s\n    mapping_file: %s\n",
			yq(a.OdooURL), yq(a.Database), yq(a.User), yq(a.Password), yq(a.MappingFileName()))
	default:
		return nil, fmt.Errorf("tipo de ERP desconocido: %q", a.ERPType)
	}
	b.WriteString("store:\n  path: data/agent.db\n")
	b.WriteString("log:\n  format: text\n  file: data/erp-agent.log\n")
	fmt.Fprintf(&b, "orders:\n  enabled: %t\n", a.Orders)

	data := []byte(b.String())
	if _, err := config.Parse(data, func(string) string { return "" }); err != nil {
		return nil, fmt.Errorf("la configuración generada no es válida: %w", err)
	}
	return data, nil
}
