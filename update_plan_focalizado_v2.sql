-- ==============================================================================
-- Plan Focalizado de Ventas v2 — Migración Completa (Diagrama BPMN v2)
-- Tablas y columnas en schema portal_afv — ejecutar en Supabase SQL Editor
-- Idempotente: seguro ejecutar sobre instalaciones nuevas o con v1 existente.
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS portal_afv;

-- 1. Asegurar tablas base v1 si no existen
CREATE TABLE IF NOT EXISTS portal_afv.planes_focalizados (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_asesor      uuid REFERENCES portal_afv.usuarios(id) ON DELETE CASCADE,
  empresa        text NOT NULL,
  nombre_plan    text NOT NULL,
  fecha_plan     date DEFAULT CURRENT_DATE,
  fecha_inicio   date,
  fecha_fin      date,
  estado         text DEFAULT 'borrador',
  created_at     timestamptz DEFAULT now()
);

-- Ampliar estados permitidos en planes_focalizados
DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'portal_afv.planes_focalizados'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%estado%'
  LOOP
    EXECUTE format('ALTER TABLE portal_afv.planes_focalizados DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE portal_afv.planes_focalizados
  ADD CONSTRAINT planes_focalizados_estado_check
  CHECK (estado IN ('borrador', 'en_revision', 'observado', 'aprobado', 'activo', 'cerrado'));

-- Nuevas columnas v2 en planes_focalizados
ALTER TABLE portal_afv.planes_focalizados
  ADD COLUMN IF NOT EXISTS modo text NOT NULL DEFAULT 'real' CHECK (modo IN ('real', 'practica')),
  ADD COLUMN IF NOT EXISTS es_plantilla_induccion boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS plantilla_origen_id uuid,
  ADD COLUMN IF NOT EXISTS presupuesto_total numeric(14,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS datos_practica_cantidad integer DEFAULT 5,
  ADD COLUMN IF NOT EXISTS fuente_datos_resumen jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS analisis_venta_config jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS surtido_brechas jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS descuentos_comerciales jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS descuentos_financieros jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS plan_clientes jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS ruteo_semanal jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS cobranza_plan jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS plan_30_dias jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS observaciones_revision text,
  ADD COLUMN IF NOT EXISTS revisado_por text,
  ADD COLUMN IF NOT EXISTS revisado_at timestamptz,
  ADD COLUMN IF NOT EXISTS enviado_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

-- Garantizar unicidad: 1 Plan Real y 1 Plan de Práctica por asesor
-- Si existen duplicados previos de v1, conservar solo el más reciente por (id_asesor, modo)
DELETE FROM portal_afv.planes_focalizados a
USING portal_afv.planes_focalizados b
WHERE a.id_asesor IS NOT NULL
  AND a.id_asesor = b.id_asesor
  AND a.modo = b.modo
  AND (a.created_at < b.created_at OR (a.created_at = b.created_at AND a.id::text < b.id::text));

CREATE UNIQUE INDEX IF NOT EXISTS uq_pf_asesor_modo
  ON portal_afv.planes_focalizados (id_asesor, modo)
  WHERE id_asesor IS NOT NULL;

-- 2. Tablas hijas v1 (asegurar existencia)
CREATE TABLE IF NOT EXISTS portal_afv.pf_marcas_clientes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan        uuid REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  marca          text NOT NULL,
  cliente_nombre text NOT NULL
);

CREATE TABLE IF NOT EXISTS portal_afv.pf_pedido_propuesto (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan             uuid REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  id_marca_cliente    uuid REFERENCES portal_afv.pf_marcas_clientes(id) ON DELETE CASCADE,
  codigo_articulo     text,
  nombre_articulo     text,
  cantidad_propuesta  integer DEFAULT 1
);

CREATE TABLE IF NOT EXISTS portal_afv.pf_marketing (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan        uuid REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  marca          text,
  tipo_material  text,
  cantidad       integer DEFAULT 0,
  observacion    text
);

ALTER TABLE portal_afv.pf_marketing
  ADD COLUMN IF NOT EXISTS cliente_nombre text,
  ADD COLUMN IF NOT EXISTS id_material_pop uuid;

CREATE TABLE IF NOT EXISTS portal_afv.pf_asesoria (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan         uuid REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  tipo_asesoria   text,
  frecuencia      text,
  duracion_horas  numeric(4,1),
  descripcion     text
);

ALTER TABLE portal_afv.pf_asesoria
  ADD COLUMN IF NOT EXISTS pilar_saber text;

CREATE TABLE IF NOT EXISTS portal_afv.pf_condiciones (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan                    uuid REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  descuento_seleccionado     numeric(5,2) DEFAULT 0,
  propuesta_descuento        text,
  dias_credito_seleccionados integer DEFAULT 0,
  propuesta_dias_credito     text,
  observaciones              text
);

CREATE TABLE IF NOT EXISTS portal_afv.pf_config_descuentos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa     text NOT NULL,
  porcentaje  numeric(5,2) NOT NULL,
  descripcion text,
  activo      boolean DEFAULT true,
  created_at  timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS portal_afv.pf_config_dias_credito (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa    text NOT NULL,
  dias       integer NOT NULL CHECK (dias BETWEEN 1 AND 60),
  activo     boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

-- 3. Nuevas tablas v2

-- Dataset cargado en Modo Real (Excel del asesor) o generado en Modo Práctica
CREATE TABLE IF NOT EXISTS portal_afv.pf_datasets_venta (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan          uuid UNIQUE REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  id_asesor        uuid REFERENCES portal_afv.usuarios(id) ON DELETE CASCADE,
  modo             text NOT NULL CHECK (modo IN ('real', 'practica')),
  origen_archivo   text,
  ventas_mensuales jsonb DEFAULT '[]'::jsonb,
  clientes_cartera jsonb DEFAULT '[]'::jsonb,
  catalogo_precios jsonb DEFAULT '[]'::jsonb,
  updated_at       timestamptz DEFAULT now()
);

-- Paso 2b, Paso 3 y Paso 4: Análisis de clientes y reparto de presupuesto (suma = 100%)
CREATE TABLE IF NOT EXISTS portal_afv.pf_analisis_clientes (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan                uuid REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  codigo_cliente         text,
  nombre_cliente         text NOT NULL,
  venta_historica        numeric(14,2) DEFAULT 0,
  presupuesto_actual     numeric(14,2) DEFAULT 0,
  tomado_en_cuenta       boolean DEFAULT true,
  tipo_cliente           text,
  tamano                 text,
  capacidad              text,
  potencial              text,
  participacion_cartera  numeric(6,2) DEFAULT 0,
  porcentaje_presupuesto numeric(6,2) DEFAULT 0,
  monto_presupuesto      numeric(14,2) DEFAULT 0,
  orden                  integer DEFAULT 0
);

-- Catálogo de Material POP disponible (Carril Compras administrado por Admin)
CREATE TABLE IF NOT EXISTS portal_afv.pf_config_material_pop (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa             text NOT NULL,
  marca               text DEFAULT 'General',
  tipo_material       text NOT NULL,
  descripcion         text,
  cantidad_disponible integer DEFAULT 0,
  activo              boolean DEFAULT true,
  actualizado_por     text,
  created_at          timestamptz DEFAULT now()
);

-- Configuración de parámetros por defecto del Modo Práctica (Admin / Evaluador)
CREATE TABLE IF NOT EXISTS portal_afv.pf_config_practica (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa                   text UNIQUE NOT NULL,
  cantidad_clientes_default integer DEFAULT 5 CHECK (cantidad_clientes_default BETWEEN 2 AND 30),
  cantidad_marcas_default   integer DEFAULT 3 CHECK (cantidad_marcas_default BETWEEN 1 AND 15),
  meses_historia_default    integer DEFAULT 3 CHECK (meses_historia_default BETWEEN 1 AND 12),
  permitir_elegir_asesor    boolean DEFAULT true,
  actualizado_por           text,
  updated_at                timestamptz DEFAULT now()
);

-- Historial de revisiones, devoluciones, aprobaciones y reenvíos
CREATE TABLE IF NOT EXISTS portal_afv.pf_historial_revisiones (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_plan           uuid REFERENCES portal_afv.planes_focalizados(id) ON DELETE CASCADE,
  accion            text NOT NULL CHECK (accion IN ('guardado', 'enviado', 'observado', 'aprobado', 'reenviado', 'plantilla_publicada', 'plantilla_retirada')),
  estado_resultante text,
  comentario        text,
  actor_nombre      text,
  actor_rol         text,
  created_at        timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pf_datasets_plan ON portal_afv.pf_datasets_venta (id_plan);
CREATE INDEX IF NOT EXISTS idx_pf_analisis_plan ON portal_afv.pf_analisis_clientes (id_plan);
CREATE INDEX IF NOT EXISTS idx_pf_historial_plan ON portal_afv.pf_historial_revisiones (id_plan, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pf_pop_empresa ON portal_afv.pf_config_material_pop (empresa, activo);

-- 4. RLS y permisos
ALTER TABLE portal_afv.planes_focalizados     ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_marcas_clientes     ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_pedido_propuesto    ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_marketing           ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_asesoria            ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_condiciones         ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_config_descuentos   ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_config_dias_credito ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_datasets_venta      ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_analisis_clientes   ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_config_material_pop ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_config_practica     ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_afv.pf_historial_revisiones ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all pf planes" ON portal_afv.planes_focalizados;
CREATE POLICY "Allow all pf planes" ON portal_afv.planes_focalizados FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf marcas" ON portal_afv.pf_marcas_clientes;
CREATE POLICY "Allow all pf marcas" ON portal_afv.pf_marcas_clientes FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf pedido" ON portal_afv.pf_pedido_propuesto;
CREATE POLICY "Allow all pf pedido" ON portal_afv.pf_pedido_propuesto FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf marketing" ON portal_afv.pf_marketing;
CREATE POLICY "Allow all pf marketing" ON portal_afv.pf_marketing FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf asesoria" ON portal_afv.pf_asesoria;
CREATE POLICY "Allow all pf asesoria" ON portal_afv.pf_asesoria FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf condiciones" ON portal_afv.pf_condiciones;
CREATE POLICY "Allow all pf condiciones" ON portal_afv.pf_condiciones FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf cfg desc" ON portal_afv.pf_config_descuentos;
CREATE POLICY "Allow all pf cfg desc" ON portal_afv.pf_config_descuentos FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf cfg dias" ON portal_afv.pf_config_dias_credito;
CREATE POLICY "Allow all pf cfg dias" ON portal_afv.pf_config_dias_credito FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf datasets" ON portal_afv.pf_datasets_venta;
CREATE POLICY "Allow all pf datasets" ON portal_afv.pf_datasets_venta FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf analisis" ON portal_afv.pf_analisis_clientes;
CREATE POLICY "Allow all pf analisis" ON portal_afv.pf_analisis_clientes FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf cfg pop" ON portal_afv.pf_config_material_pop;
CREATE POLICY "Allow all pf cfg pop" ON portal_afv.pf_config_material_pop FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf cfg practica" ON portal_afv.pf_config_practica;
CREATE POLICY "Allow all pf cfg practica" ON portal_afv.pf_config_practica FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all pf historial" ON portal_afv.pf_historial_revisiones;
CREATE POLICY "Allow all pf historial" ON portal_afv.pf_historial_revisiones FOR ALL USING (true) WITH CHECK (true);

GRANT USAGE ON SCHEMA portal_afv TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA portal_afv TO anon, authenticated, service_role;

-- 5. Semillas iniciales idempotentes

-- Descuentos (solo si tabla vacía)
INSERT INTO portal_afv.pf_config_descuentos (empresa, porcentaje, descripcion)
SELECT v.empresa, v.porcentaje, v.descripcion
FROM (VALUES
  ('Febeca',            2.00, 'Descuento mínimo'),
  ('Febeca',            3.00, 'Descuento estándar'),
  ('Febeca',            5.00, 'Descuento especial'),
  ('Febeca',            7.00, 'Descuento por volumen'),
  ('Febeca',           10.00, 'Descuento máximo autorizado'),
  ('Beval',             2.00, 'Descuento mínimo'),
  ('Beval',             3.00, 'Descuento estándar'),
  ('Beval',             5.00, 'Descuento especial'),
  ('Sillaca',           2.00, 'Descuento mínimo'),
  ('Sillaca',           5.00, 'Descuento estándar'),
  ('Cofersa',           2.00, 'Descuento mínimo'),
  ('Cofersa',           5.00, 'Descuento estándar'),
  ('Mundial de Partes', 2.00, 'Descuento mínimo'),
  ('Mundial de Partes', 5.00, 'Descuento estándar')
) AS v(empresa, porcentaje, descripcion)
WHERE NOT EXISTS (SELECT 1 FROM portal_afv.pf_config_descuentos LIMIT 1);

-- Días de crédito (solo si tabla vacía)
INSERT INTO portal_afv.pf_config_dias_credito (empresa, dias, activo)
SELECT e.nombre, d.dias, (d.dias IN (7, 15, 30, 45, 60)) AS activo
FROM
  (SELECT unnest(ARRAY['Febeca','Beval','Sillaca','Cofersa','Mundial de Partes']) AS nombre) e,
  (SELECT generate_series(1, 60) AS dias) d
WHERE NOT EXISTS (SELECT 1 FROM portal_afv.pf_config_dias_credito LIMIT 1);

-- Material POP inicial informado por Compras / Admin (solo si tabla vacía)
INSERT INTO portal_afv.pf_config_material_pop (empresa, marca, tipo_material, descripcion, cantidad_disponible, activo)
SELECT e.nombre, m.marca, m.tipo, m.descr, m.cant, true
FROM (SELECT unnest(ARRAY['Febeca','Beval','Sillaca','Cofersa','Mundial de Partes']) AS nombre) e
CROSS JOIN (VALUES
  ('General', 'Exhibidor de Piso', 'Exhibidor metálico de piso para punto de venta', 10),
  ('General', 'Banderín / Cenefa', 'Material de visibilidad en anaquel', 25),
  ('General', 'Afiche / Material POP', 'Afiche promocional + hablador de mostrador', 40),
  ('General', 'Gorras Corporativas', 'Incentivo promocional para clientes / fuerza de venta', 20),
  ('General', 'Franelas / Uniformes', 'Dotación de marca para personal de piso', 15)
) AS m(marca, tipo, descr, cant)
WHERE NOT EXISTS (SELECT 1 FROM portal_afv.pf_config_material_pop LIMIT 1);

-- Configuración inicial Modo Práctica por empresa
INSERT INTO portal_afv.pf_config_practica (empresa, cantidad_clientes_default, cantidad_marcas_default, meses_historia_default, permitir_elegir_asesor)
SELECT e.nombre, 5, 3, 3, true
FROM (SELECT unnest(ARRAY['Febeca','Beval','Sillaca','Cofersa','Mundial de Partes']) AS nombre) e
ON CONFLICT (empresa) DO NOTHING;

NOTIFY pgrst, 'reload schema';
