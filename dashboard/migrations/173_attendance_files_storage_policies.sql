-- ============================================================
-- 173 — CHÍNH SÁCH KHO FILE "attendance-files" (sửa lỗi lưu bảng công tháng 11)
--
-- Khi chuyển dữ liệu từ dự án Supabase cũ sang, chỉ các bảng schema public được
-- copy; policy trên storage.objects của bucket attendance-files bị sót. Kết quả:
-- bấm "Lưu bảng công" báo "new row violates row-level security policy".
--
-- File này tạo lại policy cho bucket, CHỈ Admin hoặc người có cờ
-- approval_permissions.can_view_attendance_imports (Kho bảng công — trang C&B),
-- khớp đúng điều kiện hiện nút upload trên giao diện và RLS bảng attendance_imports.
-- Upload dùng upsert:true nên cần đủ INSERT + SELECT + UPDATE; nút xoá cần DELETE.
--
-- Bucket đang để public = true nên link xem/tải file (getPublicUrl) vẫn chạy như
-- cũ — file này KHÔNG đổi cấu hình bucket.
--
-- CÁCH CHẠY: Supabase Dashboard -> SQL Editor -> Run. An toàn chạy lại nhiều lần.
-- Nếu báo "must be owner of table objects": tạo tay ở Supabase > Storage >
-- attendance-files > Policies theo đúng nội dung dưới.
-- ============================================================

-- Xoá policy cũ mở cho mọi người (nếu còn sót) và policy của chính file này.
drop policy if exists "Allow public select for attendance-files" on storage.objects;
drop policy if exists "Allow public insert for attendance-files" on storage.objects;
drop policy if exists "Allow public update for attendance-files" on storage.objects;
drop policy if exists "Allow public delete for attendance-files" on storage.objects;
drop policy if exists "attendance files select hr" on storage.objects;
drop policy if exists "attendance files insert hr" on storage.objects;
drop policy if exists "attendance files update hr" on storage.objects;
drop policy if exists "attendance files delete hr" on storage.objects;

create policy "attendance files select hr" on storage.objects
  for select to authenticated using (
    bucket_id = 'attendance-files' and (
      exists (select 1 from public.allowed_users au where au.role = 'Admin' and au.email ilike auth.email())
      or exists (select 1 from public.approval_permissions ap
                 where ap.can_view_attendance_imports = true and ap.email ilike '%' || auth.email() || '%')));

create policy "attendance files insert hr" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'attendance-files' and (
      exists (select 1 from public.allowed_users au where au.role = 'Admin' and au.email ilike auth.email())
      or exists (select 1 from public.approval_permissions ap
                 where ap.can_view_attendance_imports = true and ap.email ilike '%' || auth.email() || '%')));

create policy "attendance files update hr" on storage.objects
  for update to authenticated using (
    bucket_id = 'attendance-files' and (
      exists (select 1 from public.allowed_users au where au.role = 'Admin' and au.email ilike auth.email())
      or exists (select 1 from public.approval_permissions ap
                 where ap.can_view_attendance_imports = true and ap.email ilike '%' || auth.email() || '%')))
  with check (
    bucket_id = 'attendance-files' and (
      exists (select 1 from public.allowed_users au where au.role = 'Admin' and au.email ilike auth.email())
      or exists (select 1 from public.approval_permissions ap
                 where ap.can_view_attendance_imports = true and ap.email ilike '%' || auth.email() || '%')));

create policy "attendance files delete hr" on storage.objects
  for delete to authenticated using (
    bucket_id = 'attendance-files' and (
      exists (select 1 from public.allowed_users au where au.role = 'Admin' and au.email ilike auth.email())
      or exists (select 1 from public.approval_permissions ap
                 where ap.can_view_attendance_imports = true and ap.email ilike '%' || auth.email() || '%')));

-- KIỂM TRA 1: mong đợi đúng 4 dòng (DELETE, INSERT, SELECT, UPDATE).
select policyname, cmd from pg_policies
where schemaname = 'storage' and tablename = 'objects'
  and (coalesce(qual, '') || coalesce(with_check, '')) like '%attendance-files%'
order by cmd;

-- KIỂM TRA 2: danh sách người được upload (ngoài Admin).
select email, name from public.approval_permissions where can_view_attendance_imports = true;
