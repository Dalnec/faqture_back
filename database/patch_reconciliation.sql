-- ----------------------------------------------------------------------------
-- MIGRACION: CONCILIACION DE COMPROBANTES (venta - FAQTURE - PRO - SUNAT)
-- ----------------------------------------------------------------------------
-- Ejecutar en la BD de Faqture antes de desplegar. Solo crea tablas nuevas en public: no modifica ni borra
-- nada existente, y se puede ejecutar mas de una vez.

-- Sistemas de venta de cada empresa (Zenda, Flizzy, Farma...): de donde se leen sus ventas.
CREATE TABLE IF NOT EXISTS public.reconciliation_sources (
    id SERIAL PRIMARY KEY,
    id_company INTEGER NOT NULL REFERENCES public.company(id_company) ON DELETE CASCADE,
    system VARCHAR(20) NOT NULL,
    base_url VARCHAR(500) NOT NULL,
    instance_id VARCHAR(64),               -- identifica la instalacion aunque cambie de dominio
    token_encrypted TEXT NOT NULL,         -- cifrado con una clave derivada de JWT_SECRET
    token_last4 VARCHAR(4) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_tested_at TIMESTAMPTZ,
    last_test_ok BOOLEAN,
    last_test_message VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id_company, base_url),
    UNIQUE (id_company, system, instance_id)
);

-- Cada conciliacion de una empresa en un rango de fechas.
CREATE TABLE IF NOT EXISTS public.reconciliation_runs (
    id SERIAL PRIMARY KEY,
    id_company INTEGER NOT NULL REFERENCES public.company(id_company) ON DELETE CASCADE,
    date_from DATE NOT NULL,
    date_to DATE NOT NULL,
    plan JSONB NOT NULL,                   -- fuentes leidas y si se consulto a SUNAT
    tolerance NUMERIC(12, 3) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'COLLECTING', 'EVALUATING', 'COMPLETED', 'FAILED')),
    coverage JSONB,
    summary JSONB,
    findings_count INTEGER NOT NULL DEFAULT 0,
    critical_count INTEGER NOT NULL DEFAULT 0,
    requested_by VARCHAR(100),
    error_reason VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);
-- Una sola conciliacion en curso por empresa.
CREATE UNIQUE INDEX IF NOT EXISTS reconciliation_runs_active_uq ON public.reconciliation_runs (id_company)
    WHERE status IN ('PENDING', 'COLLECTING', 'EVALUATING');
CREATE INDEX IF NOT EXISTS reconciliation_runs_company_idx ON public.reconciliation_runs (id_company, id DESC);

-- Lo que se leyo de cada fuente (copia de trabajo: los comprobantes reales no se tocan).
CREATE TABLE IF NOT EXISTS public.reconciliation_documents (
    id BIGSERIAL PRIMARY KEY,
    id_run INTEGER NOT NULL REFERENCES public.reconciliation_runs(id) ON DELETE CASCADE,
    document_key VARCHAR(40) NOT NULL,
    source VARCHAR(10) NOT NULL,
    sales_origin VARCHAR(120),
    issue_date DATE,
    currency_code VARCHAR(3),
    total NUMERIC(20, 10),
    canonical_status VARCHAR(30) NOT NULL,
    data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS reconciliation_documents_key_idx ON public.reconciliation_documents (id_run, document_key);

CREATE TABLE IF NOT EXISTS public.reconciliation_findings (
    id BIGSERIAL PRIMARY KEY,
    id_run INTEGER NOT NULL REFERENCES public.reconciliation_runs(id) ON DELETE CASCADE,
    document_key VARCHAR(40) NOT NULL,
    document_type VARCHAR(2),
    series VARCHAR(10) NOT NULL,
    number INTEGER NOT NULL,
    issue_date DATE,
    rule VARCHAR(20) NOT NULL,
    severity VARCHAR(10) NOT NULL,
    message TEXT NOT NULL,
    sales_origin VARCHAR(120),
    sales_total NUMERIC(20, 10),
    faqture_total NUMERIC(20, 10),
    pro_total NUMERIC(20, 10),
    difference NUMERIC(20, 10),
    sales_status VARCHAR(30),
    faqture_status VARCHAR(30),
    pro_status VARCHAR(30),
    sunat_status VARCHAR(30)
);
CREATE INDEX IF NOT EXISTS reconciliation_findings_run_idx ON public.reconciliation_findings (id_run, severity, issue_date);
CREATE INDEX IF NOT EXISTS reconciliation_findings_key_idx ON public.reconciliation_findings (id_run, document_key);
