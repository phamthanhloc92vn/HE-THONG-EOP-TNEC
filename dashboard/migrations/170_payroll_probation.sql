-- ============================================================
-- 170 — LƯƠNG THỬ VIỆC: CÔNG TẮC PHỤ CẤP + TỶ LỆ HƯỞNG THEO TỪNG NGƯỜI
--
-- YÊU CẦU (user chốt 16/12/2026), tab "Bảng lương & BHXH > Cài đặt chung":
--   * Công tắc "Người thử việc có hưởng phụ cấp xăng + điện thoại" (tiền ăn không đổi).
--   * Mỗi người thử việc có tỷ lệ hưởng riêng (100%, 85%... tuỳ thỏa thuận), nhân vào
--     Lương CB + Thưởng HQCV đã tính theo ngày công. Không nhân phụ cấp, bảo hiểm.
--
-- THÊM GÌ:
--   payroll_settings.probation_allowances   mặc định true = giữ hành vi cũ (có phụ cấp).
--   bảng payroll_probation_pay              1 dòng / mã NV; chưa có dòng = hưởng 100%.
--
-- QUYỀN: y hệt payroll_settings (167) — Admin hoặc can_view_salary_caller().
--
-- CÁCH CHẠY: Supabase Dashboard -> SQL Editor. An toàn chạy lại nhiều lần.
-- YÊU CẦU: đã chạy 167.
-- ============================================================
alter table public.payroll_settings add column if not exists probation_allowances boolean not null default true;

create table if not exists public.payroll_probation_pay (
  employee_code  text primary key,
  employee_name  text not null,
  percent        numeric not null default 100 check (percent > 0 and percent <= 100),
  updated_at     timestamptz not null default now()
);

alter table public.payroll_probation_pay enable row level security;
drop policy if exists "payroll_probation_pay salary team" on public.payroll_probation_pay;
create policy "payroll_probation_pay salary team"
  on public.payroll_probation_pay for all to authenticated
  using (public.is_admin_caller() or public.can_view_salary_caller())
  with check (public.is_admin_caller() or public.can_view_salary_caller());
revoke all on public.payroll_probation_pay from anon;
revoke all on public.payroll_probation_pay from public;
grant select, insert, update, delete on public.payroll_probation_pay to authenticated;

-- ─── KIỂM TRA ───
select probation_allowances from public.payroll_settings where id = 1;
select policyname, cmd from pg_policies where schemaname = 'public' and tablename = 'payroll_probation_pay';
