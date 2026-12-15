-- Agrega la columna fecha_inicio_calle para guardar la fecha real de salida a calle
-- (cuando se deja NULL/vacía, la plataforma estima automáticamente Fecha de Ingreso + 18 días).

ALTER TABLE portal_afv.usuarios
  ADD COLUMN IF NOT EXISTS fecha_inicio_calle text;

ALTER TABLE portal_afv.import_respuestas_excel
  ADD COLUMN IF NOT EXISTS fecha_inicio_calle text;

-- Recargar caché de esquema de PostgREST (API de Supabase)
NOTIFY pgrst, 'reload schema';
