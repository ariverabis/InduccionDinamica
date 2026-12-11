-- ==============================================================================
-- Tabla para Plan de Actividades Complementarias (otras inducciones en conjunto)
-- Asociada directamente a cada asesor (id_asesor).
-- Ejecutar en el SQL Editor de Supabase.
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS portal_afv;

CREATE TABLE IF NOT EXISTS portal_afv.actividades_complementarias (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_asesor         uuid NOT NULL REFERENCES portal_afv.usuarios(id) ON DELETE CASCADE,
  fecha_programada  date NOT NULL,
  actividad         text NOT NULL,
  tipo_induccion    text DEFAULT 'Inducción Complementaria',
  estado            text DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'realizado')),
  observacion       text,
  created_at        timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_actividades_comp_asesor
  ON portal_afv.actividades_complementarias (id_asesor, fecha_programada);

ALTER TABLE portal_afv.actividades_complementarias ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all actividades complementarias" ON portal_afv.actividades_complementarias;
CREATE POLICY "Allow all actividades complementarias"
  ON portal_afv.actividades_complementarias
  FOR ALL
  USING (true)
  WITH CHECK (true);

GRANT USAGE ON SCHEMA portal_afv TO anon, authenticated, service_role;
GRANT ALL ON TABLE portal_afv.actividades_complementarias TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
