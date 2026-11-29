package chrystal

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"

	"github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/erp"
)

var _ erp.WriteIsolationChecker = (*Adapter)(nil)

// VerifyWriteIsolation comprueba, preguntándole a PostgreSQL, que el rol con el que conecta el agente NO puede
// escribir fuera de los borradores: ni en tablas fiscales ni en los datos maestros que solo lee, ni modificar o
// borrar los propios borradores, y que no es superusuario ni miembro de pg_write_all_data. Es la verificación en
// vivo de la segunda capa de la garantía de cero riesgo contable: no basta con que exista un rol restringido, hay
// que comprobar que es el que se usa.
//
// Devuelve *erp.UnsafeLoginError si el rol puede escribir donde no debe; cualquier otro error (conexión caída...)
// es transitorio.
func (a *Adapter) VerifyWriteIsolation(ctx context.Context) error {
	m := a.mapping
	if m.OrderDraft == nil {
		return nil // sin order_draft el agente no escribe nada
	}
	var problems []string

	// Atributos del rol y roles con escritura global.
	var user string
	var super, writeAll bool
	if err := a.queryRow(ctx, `SELECT current_user::text, r.rolsuper,
			EXISTS (SELECT 1 FROM pg_roles w WHERE w.rolname = 'pg_write_all_data') AND pg_has_role(current_user, 'pg_write_all_data', 'USAGE')
		FROM pg_roles r WHERE r.rolname = current_user`, nil, &user, &super, &writeAll); err != nil {
		return fmt.Errorf("chrystal: comprobando los permisos del rol: %w", err)
	}
	if super {
		problems = append(problems, "es superusuario")
	}
	if writeAll {
		problems = append(problems, "pertenece al rol pg_write_all_data")
	}

	// Tablas protegidas: ningún permiso de escritura. Tablas del borrador: INSERT sí; UPDATE, DELETE y TRUNCATE no.
	check := func(table string, ops ...string) error {
		var exists sql.NullBool
		got := make([]sql.NullBool, len(ops))
		dest := []any{&exists}
		var sel []string
		for i, op := range ops {
			dest = append(dest, &got[i])
			sel = append(sel, fmt.Sprintf("CASE WHEN to_regclass($1) IS NULL THEN NULL ELSE has_table_privilege(current_user, $1::text, '%s') END", op))
		}
		if err := a.queryRow(ctx, "SELECT to_regclass($1) IS NOT NULL, "+strings.Join(sel, ", "), []any{table}, dest...); err != nil {
			return fmt.Errorf("chrystal: comprobando los permisos sobre %s: %w", table, err)
		}
		var can []string
		for i, op := range ops {
			if got[i].Valid && got[i].Bool {
				can = append(can, op)
			}
		}
		if len(can) > 0 {
			sort.Strings(can)
			problems = append(problems, fmt.Sprintf("puede %s en %s", strings.Join(can, "/"), table))
		}
		return nil
	}
	for _, t := range m.ProtectedSet() {
		if err := check(t, "INSERT", "UPDATE", "DELETE", "TRUNCATE"); err != nil {
			return err
		}
	}
	for _, t := range m.OrderDraft.WriteTables() {
		if err := check(t, "UPDATE", "DELETE", "TRUNCATE"); err != nil {
			return err
		}
	}

	if len(problems) > 0 {
		return &erp.UnsafeLoginError{Login: user, Problems: problems}
	}
	return nil
}

// queryRow ejecuta una consulta de una fila y copia las columnas en dest.
func (a *Adapter) queryRow(ctx context.Context, query string, args []any, dest ...any) error {
	rows, err := a.db.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return err
		}
		return sql.ErrNoRows
	}
	if err := rows.Scan(dest...); err != nil {
		return err
	}
	return rows.Err()
}
