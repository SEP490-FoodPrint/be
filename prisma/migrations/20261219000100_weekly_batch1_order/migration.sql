-- Yêu cầu nhập hàng Đợt 1 theo tuần (specs/weekly-batch1-order).
-- Một yêu cầu tuần cho mỗi (trường, NCC, tuần); bên dưới vẫn là yêu cầu cung ứng từng ngày gắn week_id.
BEGIN;

CREATE TABLE foodprint.supply_request_weeks (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code varchar(20) NOT NULL,
  school_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  week_start_date date NOT NULL,
  note text,
  vehicle_plate varchar(40),
  created_by_user_id uuid NOT NULL,
  accepted_by_user_id uuid,
  accepted_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT supply_request_weeks_pkey PRIMARY KEY (id),
  CONSTRAINT supply_request_weeks_code_format CHECK (code ~ '^FP-WR-[0-9]{5}$'),
  CONSTRAINT supply_request_weeks_monday CHECK (EXTRACT(ISODOW FROM week_start_date) = 1),
  CONSTRAINT supply_request_weeks_accepted CHECK ((accepted_by_user_id IS NULL) = (accepted_at IS NULL)),
  CONSTRAINT supply_request_weeks_school_id_fkey FOREIGN KEY (school_id)
    REFERENCES foodprint.schools(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT supply_request_weeks_supplier_id_fkey FOREIGN KEY (supplier_id)
    REFERENCES foodprint.suppliers(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT supply_request_weeks_created_by_user_id_fkey FOREIGN KEY (created_by_user_id)
    REFERENCES foodprint.users(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT supply_request_weeks_accepted_by_user_id_fkey FOREIGN KEY (accepted_by_user_id)
    REFERENCES foodprint.users(id) ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX uq_supply_request_weeks_code ON foodprint.supply_request_weeks(code);
CREATE UNIQUE INDEX uq_supply_request_weeks_school_supplier_week
  ON foodprint.supply_request_weeks(school_id, supplier_id, week_start_date);
CREATE INDEX idx_supply_request_weeks_supplier_week
  ON foodprint.supply_request_weeks(supplier_id, week_start_date);

-- Cơ sở cung ứng NCC chọn cho từng nguyên liệu khi tiếp nhận tuần.
CREATE TABLE foodprint.supply_request_week_sources (
  week_id uuid NOT NULL,
  ingredient_entry_id uuid NOT NULL,
  source_facility_id uuid NOT NULL,
  CONSTRAINT supply_request_week_sources_pkey PRIMARY KEY (week_id, ingredient_entry_id),
  CONSTRAINT supply_request_week_sources_week_id_fkey FOREIGN KEY (week_id)
    REFERENCES foodprint.supply_request_weeks(id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT supply_request_week_sources_entry_fkey FOREIGN KEY (ingredient_entry_id)
    REFERENCES foodprint.ingredient_entries(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT supply_request_week_sources_facility_fkey FOREIGN KEY (source_facility_id)
    REFERENCES foodprint.source_facilities(id) ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX idx_supply_request_week_sources_facility
  ON foodprint.supply_request_week_sources(source_facility_id);

ALTER TABLE foodprint.supply_requests
  ADD COLUMN week_id uuid,
  ADD COLUMN requested_delivery_time time(6),
  ADD CONSTRAINT supply_requests_week_id_fkey FOREIGN KEY (week_id)
    REFERENCES foodprint.supply_request_weeks(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  -- Yêu cầu tuần chỉ chứa đơn đồ tươi Đợt 1 có ngày và giờ giao.
  ADD CONSTRAINT chk_supply_requests_week CHECK (
    week_id IS NULL OR (
      order_type = 'DIRECT_USE' AND batch_no = 1
      AND requested_delivery_date IS NOT NULL
      AND requested_delivery_time IS NOT NULL
    )
  );
CREATE INDEX idx_supply_requests_week ON foodprint.supply_requests(week_id);
-- Mỗi yêu cầu tuần có tối đa một đơn ngày cho mỗi ngày.
CREATE UNIQUE INDEX uq_supply_requests_week_day
  ON foodprint.supply_requests(week_id, requested_delivery_date)
  WHERE week_id IS NOT NULL;

COMMIT;
