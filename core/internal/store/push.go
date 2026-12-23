package store

import "context"

// PushDevices lists the browsers that get notifications, as internal/push wrote them.
func (s *Store) PushDevices(ctx context.Context) ([]string, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT device FROM push_devices ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var d string
		if err = rows.Scan(&d); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *Store) PutPushDevice(ctx context.Context, endpoint, device string) error {
	_, err := s.w.ExecContext(ctx, `INSERT INTO push_devices (endpoint, device, created_at) VALUES (?, ?, ?)
		ON CONFLICT (endpoint) DO UPDATE SET device = excluded.device`, endpoint, device, now())
	return err
}

func (s *Store) DeletePushDevice(ctx context.Context, endpoint string) error {
	_, err := s.w.ExecContext(ctx, `DELETE FROM push_devices WHERE endpoint = ?`, endpoint)
	return err
}
