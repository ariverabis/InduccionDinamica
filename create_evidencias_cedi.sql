-- ==============================================================================
-- Tabla para Registro Fotográfico de Actividades en Centro de Distribución (CEDI)
-- Asociada directamente a cada asesor (id_asesor) e intento de inducción.
-- Ejecutar en el SQL Editor de Supabase.
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS portal_afv;

CREATE TABLE IF NOT EXISTS portal_afv.evidencias_cedi (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_asesor       uuid NOT NULL REFERENCES portal_afv.usuarios(id) ON DELETE CASCADE,
  intento         integer DEFAULT 1,
  foto_url        text NOT NULL,
  storage_path    text,
  nombre_archivo  text,
  tipo_archivo    text DEFAULT 'imagen',
  fecha_actividad date DEFAULT CURRENT_DATE,
  observaciones   text,
  cargado_por     text,
  created_at      timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_evidencias_cedi_asesor_intento
  ON portal_afv.evidencias_cedi (id_asesor, intento);

-- Habilitar RLS y políticas de acceso
ALTER TABLE portal_afv.evidencias_cedi ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all evidencias cedi" ON portal_afv.evidencias_cedi;
CREATE POLICY "Allow all evidencias cedi"
  ON portal_afv.evidencias_cedi
  FOR ALL
  USING (true)
  WITH CHECK (true);

-- Permisos de esquema y tabla para el cliente web
GRANT USAGE ON SCHEMA portal_afv TO anon, authenticated, service_role;
GRANT ALL ON TABLE portal_afv.evidencias_cedi TO anon, authenticated, service_role;

-- Recargar caché de esquema de PostgREST (Supabase API)
NOTIFY pgrst, 'reload schema';
