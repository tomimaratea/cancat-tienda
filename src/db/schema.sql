-- Esquema de la tienda CanCat. SQLite (node:sqlite). Montos en centavos (ARS).
PRAGMA foreign_keys = ON;

-- Versiones de los parámetros de asignación y puntuación (auditable: nunca se pisa una versión).
CREATE TABLE IF NOT EXISTS config_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  data_json   TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  note        TEXT,
  active      INTEGER NOT NULL DEFAULT 0
);

-- Cupones de descuento que identifican el origen de la compra.
CREATE TABLE IF NOT EXISTS coupons (
  code         TEXT PRIMARY KEY,
  label        TEXT NOT NULL,
  origin       TEXT NOT NULL,
  percent_off  REAL NOT NULL CHECK (percent_off > 0 AND percent_off <= 100),
  -- Decisión de negocio (2026-12-02): lo absorbe CanCat y compensa al comercio vendedor.
  funded_by    TEXT NOT NULL CHECK (funded_by IN ('cancat','comercio','compartido')),
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL
);

-- Códigos postales con centroide aproximado (para medir cercanía).
CREATE TABLE IF NOT EXISTS postal_codes (
  code      TEXT PRIMARY KEY,
  locality  TEXT NOT NULL,
  lat       REAL NOT NULL,
  lng       REAL NOT NULL
);

-- Comercios asociados: datos legales, operación y programa.
CREATE TABLE IF NOT EXISTS merchants (
  id                    TEXT PRIMARY KEY,
  is_demo               INTEGER NOT NULL DEFAULT 0,
  trade_name            TEXT NOT NULL,
  legal_name            TEXT NOT NULL,
  cuit                  TEXT NOT NULL,
  iva_condition         TEXT NOT NULL,
  legal_address         TEXT NOT NULL,
  contact_email         TEXT NOT NULL,
  contact_phone         TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('pendiente_alta','activo','suspendido','baja')),
  lat                   REAL NOT NULL,
  lng                   REAL NOT NULL,
  coverage_radius_km    REAL NOT NULL,
  offers_delivery       INTEGER NOT NULL DEFAULT 1,
  offers_pickup         INTEGER NOT NULL DEFAULT 1,
  pickup_address        TEXT,
  shipping_cost_cents   INTEGER NOT NULL,
  delivery_days_min     INTEGER NOT NULL,
  delivery_days_max     INTEGER NOT NULL,
  pickup_ready_hours    INTEGER NOT NULL,
  daily_capacity        INTEGER NOT NULL,
  -- Envíos: 'propia' (el comercio entrega con sus medios) o 'tercerizada' (operador logístico).
  delivery_mode         TEXT NOT NULL DEFAULT 'propia' CHECK (delivery_mode IN ('propia','tercerizada')),
  opening_hours         TEXT,
  locality              TEXT,
  -- Programa mayorista: solo para beneficios/categorías. NO es insumo de la asignación.
  wholesale_tier        TEXT,
  wholesale_volume_12m_cents INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

-- Cobertura explícita por código postal.
CREATE TABLE IF NOT EXISTS merchant_coverage (
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  postal_code  TEXT NOT NULL,
  PRIMARY KEY (merchant_id, postal_code)
);

-- Cumplimiento de estándares objetivos (capacitación y auditoría de marca).
CREATE TABLE IF NOT EXISTS merchant_compliance (
  merchant_id             TEXT PRIMARY KEY REFERENCES merchants(id),
  trainings_required      INTEGER NOT NULL,
  trainings_completed     INTEGER NOT NULL,
  brand_audit_items_total INTEGER NOT NULL,
  brand_audit_items_passed INTEGER NOT NULL,
  audited_at              TEXT,
  evidence_note           TEXT
);

-- Historial de desempeño previo a la tienda (en la demo: simulado, marcado is_demo).
CREATE TABLE IF NOT EXISTS merchant_metric_history (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id               TEXT NOT NULL REFERENCES merchants(id),
  period_start              TEXT NOT NULL,
  period_end                TEXT NOT NULL,
  is_demo                   INTEGER NOT NULL DEFAULT 0,
  offers                    INTEGER NOT NULL DEFAULT 0,
  accepted_in_time          INTEGER NOT NULL DEFAULT 0,
  stock_failures            INTEGER NOT NULL DEFAULT 0,
  fulfilled                 INTEGER NOT NULL DEFAULT 0,
  fulfilled_on_time         INTEGER NOT NULL DEFAULT 0,
  attributable_incidents    INTEGER NOT NULL DEFAULT 0,
  tickets                   INTEGER NOT NULL DEFAULT 0,
  tickets_resolved_in_sla   INTEGER NOT NULL DEFAULT 0,
  inventory_days            INTEGER NOT NULL DEFAULT 0,
  inventory_days_fresh      INTEGER NOT NULL DEFAULT 0
);

-- Catálogo publicado por CanCat.
CREATE TABLE IF NOT EXISTS products (
  id            TEXT PRIMARY KEY,
  sku           TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL,
  species       TEXT NOT NULL,
  presentation  TEXT NOT NULL,
  price_cents   INTEGER NOT NULL,
  warranty      TEXT NOT NULL,
  category      TEXT,
  image_url     TEXT,
  source_url    TEXT,
  active        INTEGER NOT NULL DEFAULT 1
);

-- Inventario por comercio. No se guarda el precio de reventa: no es insumo de la asignación.
CREATE TABLE IF NOT EXISTS merchant_inventory (
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  product_id   TEXT NOT NULL REFERENCES products(id),
  quantity     INTEGER NOT NULL CHECK (quantity >= 0),
  offered      INTEGER NOT NULL DEFAULT 1,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (merchant_id, product_id)
);

-- Carritos anónimos.
CREATE TABLE IF NOT EXISTS carts (
  id          TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cart_items (
  cart_id     TEXT NOT NULL REFERENCES carts(id),
  product_id  TEXT NOT NULL REFERENCES products(id),
  quantity    INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (cart_id, product_id)
);

-- Pedidos. Estados explícitos (ver src/domain/states.ts).
CREATE TABLE IF NOT EXISTS orders (
  id                    TEXT PRIMARY KEY,
  public_code           TEXT NOT NULL UNIQUE,
  access_token          TEXT NOT NULL,
  status                TEXT NOT NULL,
  cancel_reason         TEXT,
  postal_code           TEXT NOT NULL,
  locality              TEXT,
  delivery_method       TEXT NOT NULL CHECK (delivery_method IN ('envio','retiro')),
  assigned_merchant_id  TEXT REFERENCES merchants(id),
  config_version_id     INTEGER NOT NULL REFERENCES config_versions(id),
  subtotal_cents        INTEGER NOT NULL,
  -- Cupón: identifica el origen de la compra. funded_by = quién absorbe el descuento.
  coupon_code           TEXT REFERENCES coupons(code),
  origin                TEXT,
  discount_cents        INTEGER NOT NULL DEFAULT 0,
  discount_funded_by    TEXT,
  shipping_cents        INTEGER,
  total_cents           INTEGER,
  delivery_estimate     TEXT,
  delivery_due_at       TEXT,
  reservation_expires_at TEXT,
  payment_status        TEXT NOT NULL,
  payment_provider      TEXT,
  payment_reference     TEXT,
  invoice_status        TEXT NOT NULL,
  buyer_shared_at       TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  confirmed_at          TEXT,
  -- Solo demo: el recorrido se completó SIN venta real (sin pago, sin stock consumido, sin factura).
  is_simulation         INTEGER NOT NULL DEFAULT 0,
  demo_completed_at     TEXT,
  delivered_at          TEXT
);
CREATE TABLE IF NOT EXISTS order_items (
  order_id          TEXT NOT NULL REFERENCES orders(id),
  product_id        TEXT NOT NULL REFERENCES products(id),
  name_snapshot     TEXT NOT NULL,
  presentation_snapshot TEXT NOT NULL,
  unit_price_cents  INTEGER NOT NULL,
  quantity          INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

-- Datos personales del comprador, separados del pedido para no exponerlos a candidatos.
CREATE TABLE IF NOT EXISTS order_buyers (
  order_id           TEXT PRIMARY KEY REFERENCES orders(id),
  full_name          TEXT NOT NULL,
  email              TEXT NOT NULL,
  phone              TEXT NOT NULL,
  document_number    TEXT,
  street_address     TEXT,
  address_notes      TEXT,
  -- Consentimiento separado y opcional para comunicaciones comerciales del comercio vendedor.
  marketing_consent  INTEGER NOT NULL DEFAULT 0,
  marketing_consent_at TEXT,
  privacy_notice_version TEXT NOT NULL
);

-- Registro de cada vez que se revelan datos del comprador a un comercio.
CREATE TABLE IF NOT EXISTS buyer_data_disclosures (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     TEXT NOT NULL REFERENCES orders(id),
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  fields       TEXT NOT NULL,
  purpose      TEXT NOT NULL,
  disclosed_at TEXT NOT NULL
);

-- Puntajes calculados, con factores que los explican.
CREATE TABLE IF NOT EXISTS merchant_score_snapshots (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  config_version_id  INTEGER NOT NULL REFERENCES config_versions(id),
  computed_at        TEXT NOT NULL,
  score              REAL NOT NULL,
  factors_json       TEXT NOT NULL
);

-- Cada corrida de selección de candidatos (elegibilidad + orden), para auditoría.
CREATE TABLE IF NOT EXISTS assignment_runs (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id           TEXT NOT NULL REFERENCES orders(id),
  run_at             TEXT NOT NULL,
  config_version_id  INTEGER NOT NULL REFERENCES config_versions(id),
  evaluation_json    TEXT NOT NULL,
  selected_merchant_id TEXT
);

-- Intentos de asignación: oferta a un comercio, respuesta, motivo y tiempos.
CREATE TABLE IF NOT EXISTS assignment_attempts (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id           TEXT NOT NULL REFERENCES orders(id),
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  run_id             INTEGER NOT NULL REFERENCES assignment_runs(id),
  attempt_number     INTEGER NOT NULL,
  score_snapshot_id  INTEGER REFERENCES merchant_score_snapshots(id),
  offered_at         TEXT NOT NULL,
  deadline_at        TEXT NOT NULL,
  responded_at       TEXT,
  outcome            TEXT NOT NULL CHECK (outcome IN ('pendiente','aceptado','rechazado','sin_stock','sin_respuesta','anulado')),
  -- Motivo codificado (ver REJECTION_REASONS en src/config/defaults.ts) + detalle libre.
  reason_code        TEXT,
  reason             TEXT,
  UNIQUE (order_id, merchant_id)
);

-- Reservas de stock mientras el cliente paga.
CREATE TABLE IF NOT EXISTS stock_reservations (
  order_id     TEXT NOT NULL REFERENCES orders(id),
  merchant_id  TEXT NOT NULL REFERENCES merchants(id),
  product_id   TEXT NOT NULL REFERENCES products(id),
  quantity     INTEGER NOT NULL,
  expires_at   TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('activa','consumida','liberada')),
  PRIMARY KEY (order_id, product_id)
);

-- Eventos del pedido (transiciones, entrega, cancelación, reclamos, arrepentimiento).
CREATE TABLE IF NOT EXISTS order_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT NOT NULL REFERENCES orders(id),
  type        TEXT NOT NULL,
  from_status TEXT,
  to_status   TEXT,
  actor       TEXT NOT NULL,
  data_json   TEXT,
  created_at  TEXT NOT NULL
);

-- Operaciones con el procesador de pagos (solo lo que el proveedor confirmó).
CREATE TABLE IF NOT EXISTS payment_operations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     TEXT NOT NULL REFERENCES orders(id),
  provider     TEXT NOT NULL,
  operation    TEXT NOT NULL,
  result       TEXT NOT NULL,
  reference    TEXT,
  amount_cents INTEGER,
  detail       TEXT,
  created_at   TEXT NOT NULL
);

-- Factura: la emite el comercio vendedor.
CREATE TABLE IF NOT EXISTS invoices (
  order_id      TEXT PRIMARY KEY REFERENCES orders(id),
  merchant_id   TEXT NOT NULL REFERENCES merchants(id),
  status        TEXT NOT NULL,
  invoice_type  TEXT,
  invoice_number TEXT,
  informed_at   TEXT,
  verified      INTEGER NOT NULL DEFAULT 0,
  note          TEXT
);

-- Envíos tercerizados (operador logístico).
CREATE TABLE IF NOT EXISTS shipments (
  order_id       TEXT PRIMARY KEY REFERENCES orders(id),
  provider       TEXT NOT NULL,
  tracking_code  TEXT,
  status         TEXT NOT NULL,
  cost_cents     INTEGER NOT NULL,
  is_simulated   INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shipment_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT NOT NULL REFERENCES orders(id),
  status      TEXT NOT NULL,
  detail      TEXT,
  created_at  TEXT NOT NULL
);

-- Comercios de REFERENCIA: negocios reales relevados de fuentes públicas (OpenStreetMap).
-- No son adheridos, no participan de la asignación y no se muestran a compradores.
CREATE TABLE IF NOT EXISTS reference_businesses (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL,
  address      TEXT,
  locality     TEXT,
  lat          REAL NOT NULL,
  lng          REAL NOT NULL,
  source       TEXT NOT NULL,
  source_ref   TEXT,
  pipeline_status TEXT NOT NULL DEFAULT 'sin_contactar'
    CHECK (pipeline_status IN ('sin_contactar','contactado','en_negociacion','adherido','descartado')),
  notes        TEXT,
  imported_at  TEXT NOT NULL
);

-- Correos. UNIQUE(order_id, kind) garantiza un único correo de confirmación por pedido.
CREATE TABLE IF NOT EXISTS emails (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT,
  ref_code    TEXT,
  kind        TEXT NOT NULL,
  to_address  TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL,
  provider    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (order_id, kind),
  UNIQUE (ref_code, kind)
);

-- Botón de arrepentimiento.
CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  code             TEXT NOT NULL UNIQUE,
  order_code_input TEXT,
  order_id         TEXT REFERENCES orders(id),
  merchant_id      TEXT REFERENCES merchants(id),
  full_name        TEXT NOT NULL,
  email            TEXT NOT NULL,
  phone            TEXT,
  reason           TEXT,
  reference_date   TEXT,
  deadline_estimate TEXT,
  within_term_estimate TEXT NOT NULL CHECK (within_term_estimate IN ('si','no','indeterminado')),
  status           TEXT NOT NULL,
  created_at       TEXT NOT NULL
);

-- Canal de atención de CanCat (consultas y reclamos).
CREATE TABLE IF NOT EXISTS support_tickets (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  code             TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL CHECK (kind IN ('consulta','reclamo')),
  order_code_input TEXT,
  order_id         TEXT REFERENCES orders(id),
  derived_merchant_id TEXT REFERENCES merchants(id),
  attributable_to_merchant INTEGER,
  full_name        TEXT NOT NULL,
  email            TEXT NOT NULL,
  message          TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('abierto','derivado','resuelto')),
  created_at       TEXT NOT NULL,
  resolved_at      TEXT,
  resolution_note  TEXT
);

CREATE INDEX IF NOT EXISTS idx_attempts_pending ON assignment_attempts(outcome, deadline_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_merchant ON merchant_score_snapshots(merchant_id, computed_at);

-- Pedido sin comercio: el comprador puede dejar OPCIONALMENTE un correo para un único aviso si
-- aparece una alternativa. Solo se acepta con un proveedor de correo verificado. Este correo
-- nunca se comparte con comercios (no se une con ninguna vista de comercio).
CREATE TABLE IF NOT EXISTS alternative_notice_requests (
  order_id     TEXT PRIMARY KEY REFERENCES orders(id),
  email        TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  notified_at  TEXT
);

-- Catálogo configurable de motivos de falta (se siembra desde DEFAULT_ISSUE_REASONS).
CREATE TABLE IF NOT EXISTS issue_reasons (
  code            TEXT PRIMARY KEY,
  label           TEXT NOT NULL,
  responsible     TEXT NOT NULL CHECK (responsible IN ('comercio','comprador','cancat','operador_logistico','fuerza_mayor','a_determinar')),
  kinds           TEXT NOT NULL,
  counts_as_stock INTEGER NOT NULL DEFAULT 0,
  system_only     INTEGER NOT NULL DEFAULT 0,
  requires_detail INTEGER NOT NULL DEFAULT 0,
  active          INTEGER NOT NULL DEFAULT 1,
  updated_at      TEXT NOT NULL,
  updated_by      TEXT NOT NULL
);

-- Cancelaciones, faltas de entrega, faltantes y reclamos con motivo estructurado y responsable.
-- Solo las filas con responsible = 'comercio' cuentan en el puntaje del comercio.
CREATE TABLE IF NOT EXISTS order_issues (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        TEXT NOT NULL REFERENCES orders(id),
  merchant_id     TEXT REFERENCES merchants(id),
  kind            TEXT NOT NULL CHECK (kind IN ('cancelacion','falta_entrega','faltante','reclamo')),
  reason_code     TEXT NOT NULL REFERENCES issue_reasons(code),
  responsible     TEXT NOT NULL CHECK (responsible IN ('comercio','comprador','cancat','operador_logistico','fuerza_mayor','a_determinar')),
  detail          TEXT,
  declared_by     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  reviewed_by     TEXT,
  reviewed_at     TEXT,
  review_note     TEXT
);
CREATE INDEX IF NOT EXISTS idx_issues_merchant ON order_issues(merchant_id, created_at);


-- Historial de cada reclasificación de responsable: evidencia, autor y fecha. No se borra.
CREATE TABLE IF NOT EXISTS issue_reviews (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT NOT NULL CHECK (source IN ('intento','incidencia')),
  ref_id      INTEGER NOT NULL,
  order_id    TEXT NOT NULL REFERENCES orders(id),
  before      TEXT,
  after       TEXT NOT NULL,
  evidence    TEXT NOT NULL,
  reviewer    TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_issue_reviews_ref ON issue_reviews(source, ref_id);

-- Auditoría de cambios administrativos (cupos, asignación de revisores, liquidaciones).
CREATE TABLE IF NOT EXISTS admin_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  action      TEXT NOT NULL,
  detail      TEXT,
  by          TEXT NOT NULL DEFAULT 'admin',
  created_at  TEXT NOT NULL
);

-- Códigos de origen (QR/enlace/código). Separados de los cupones de descuento: un código de
-- origen solo atribuye el pedido; no cambia el precio.
CREATE TABLE IF NOT EXISTS origin_codes (
  code            TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('paseador','adiestrador','peluqueria','barrio','otro')),
  holder_name     TEXT NOT NULL,
  -- Solo paseadores y adiestradores cobran comisión. null = usa el porcentaje general vigente.
  commission_pct  REAL,
  active          INTEGER NOT NULL DEFAULT 1,
  is_demo         INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);

-- Porcentaje general de comisión, versionado (el vigente es el último activo).
CREATE TABLE IF NOT EXISTS commission_settings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  default_pct  REAL NOT NULL,
  created_at   TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  note         TEXT
);

-- Devoluciones registradas por CanCat (parciales o totales), por producto.
CREATE TABLE IF NOT EXISTS order_returns (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      TEXT NOT NULL REFERENCES orders(id),
  product_id    TEXT NOT NULL,
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  amount_cents  INTEGER NOT NULL,
  note          TEXT,
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

-- Pagos de comisiones registrados a mano (CanCat transfiere por fuera; acá no se mueve dinero).
CREATE TABLE IF NOT EXISTS commission_payouts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  origin_code   TEXT NOT NULL REFERENCES origin_codes(code),
  month         TEXT NOT NULL,
  amount_cents  INTEGER NOT NULL,
  order_ids     TEXT NOT NULL,
  reference     TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS commission_paid_orders (
  order_id   TEXT PRIMARY KEY REFERENCES orders(id),
  payout_id  INTEGER NOT NULL REFERENCES commission_payouts(id)
);
