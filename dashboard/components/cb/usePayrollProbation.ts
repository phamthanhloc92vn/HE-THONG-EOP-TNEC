"use client";
// Tỷ lệ hưởng lương thử việc theo từng người (payroll_probation_pay, migration 170).
// Chưa chạy migration / chưa có dòng -> không có trong map = hưởng 100%.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

// Khoá map: bỏ số 0 đầu, chữ thường — khớp mã NV giữa bảng công, hồ sơ và hợp đồng
export const codeKey = (c?: string | null) => String(c || "").replace(/^0+/, "").trim().toLowerCase();

export function usePayrollProbation() {
  const [pct, setPct] = useState<Record<string, number>>({});
  useEffect(() => {
    supabase.from("payroll_probation_pay").select("employee_code, percent").then(({ data }) => {
      const m: Record<string, number> = {};
      (data || []).forEach((r: { employee_code: string; percent: number }) => { m[codeKey(r.employee_code)] = Number(r.percent) || 100; });
      setPct(m);
    });
  }, []);
  return pct;
}
