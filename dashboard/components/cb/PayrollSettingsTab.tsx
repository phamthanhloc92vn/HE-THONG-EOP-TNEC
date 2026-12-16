"use client";
// Tab "Bảng lương & BHXH > Cài đặt chung": thông số theo luật/chính sách (công chuẩn,
// giảm trừ gia cảnh, % bảo hiểm, biểu thuế TNCN). Lưu 1 lần -> Tính lương, BHXH, phiếu
// lương, hồ sơ đều áp theo. Tháng đã chốt giữ số cũ cho tới khi bấm "Chốt lại".
import { ReactNode, useMemo, useState } from "react";
import { CalendarDays, Percent, RotateCcw, Save, Search, ShieldCheck, UserCheck, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { ALLOWANCE_TIER_LABEL, AllowanceTier, isFlatTaxContract, PAYROLL_SETTINGS_DEFAULT, PayrollSettings, TaxBracket } from "@/lib/payroll";
import { ContractLite, mergeDepartments, pickContract, plain, vnd } from "./PayrollCalcTab";
import { codeKey, usePayrollProbation } from "./usePayrollProbation";

const toNum = (v: string) => Number(v.replace(/\D/g, "")) || 0;
// % hiển thị tối đa 2 số lẻ: 0.015 -> 1.5
const pctOf = (r: number) => +(r * 100).toFixed(2);

// ─── Thành phần giao diện dùng riêng cho tab này ───
// Nền nhạt riêng cho từng cấp phụ cấp
const TIER_BG: Record<AllowanceTier, string> = {
  senior: "bg-violet-50/70 border-violet-100",
  mid: "bg-sky-50/70 border-sky-100",
  junior: "bg-emerald-50/70 border-emerald-100",
  staff: "bg-amber-50/70 border-amber-100",
};
const FOCUS = "focus-within:border-[#005BAC] focus-within:ring-2 focus-within:ring-[#005BAC]/15";

function Section({ icon, title, desc, children, className = "" }: { icon: ReactNode; title: string; desc?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`bg-white rounded-2xl border border-slate-200/70 shadow-sm ${className}`}>
      <header className="flex items-center gap-3 px-5 py-4 border-b border-slate-100">
        <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#005BAC] to-[#00AEEF] text-white flex items-center justify-center shrink-0">{icon}</span>
        <div className="min-w-0">
          <h4 className="font-heading font-extrabold text-slate-800 text-sm leading-tight">{title}</h4>
          {desc && <p className="text-[11px] text-slate-400 font-medium mt-0.5">{desc}</p>}
        </div>
      </header>
      <div className="p-5">{children}</div>
    </section>
  );
}

// Một dòng cấu hình: nhãn + chú thích bên trái, ô nhập bên phải
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0 border-b border-slate-100 last:border-0">
      <div className="min-w-0">
        <div className="text-xs font-bold text-slate-700">{label}</div>
        {hint && <div className="text-[11px] text-slate-400 font-medium mt-0.5">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

// Ô nhập có đơn vị (đ, %, ngày) dính liền bên phải
function Box({ suffix, width = "w-40", ...props }: { suffix: string; width?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <span className={`inline-flex items-center rounded-lg border border-slate-200 bg-slate-50/60 pr-2.5 shrink-0 ${width} ${FOCUS}`}>
      <input {...props} className="w-full min-w-0 bg-transparent text-right text-xs font-bold text-slate-800 px-2.5 py-2 outline-none tabular-nums" />
      <span className="text-[11px] font-bold text-slate-400 select-none">{suffix}</span>
    </span>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer ${checked ? "bg-emerald-500" : "bg-slate-300"}`}>
      <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : ""}`} />
    </button>
  );
}

type ProbationEmp = { employee_code?: string; name: string; department?: string; status?: string };

export default function PayrollSettingsTab({ settings, employees, contracts, departments, onSaved, notify }: {
  settings: PayrollSettings;
  departments: string[];
  employees: ProbationEmp[];
  contracts: ContractLite[];
  onSaved: (s: PayrollSettings) => void;
  notify: (msg: string, type?: "success" | "error") => void;
}) {
  const [draft, setDraft] = useState<PayrollSettings>(settings);
  const [saving, setSaving] = useState(false);
  // Người đang thử việc/CTV: lấy từ danh sách nhân viên, loại HĐ theo Hợp đồng nhân sự
  const savedPct = usePayrollProbation();
  const [pctEdits, setPctEdits] = useState<Record<string, number>>({});
  const [probSearch, setProbSearch] = useState("");
  const [probDept, setProbDept] = useState("");
  const probationers = useMemo(() => employees.filter(e =>
    e.employee_code && !(e.status || "").toLowerCase().includes("nghỉ việc")
    && isFlatTaxContract(pickContract(contracts, e.employee_code, e.name)?.type)
  ), [employees, contracts]);
  const probDepts = useMemo(() => mergeDepartments(departments, probationers.map(e => e.department || "")).filter(Boolean), [departments, probationers]);
  const probVisible = probationers.filter(e => (!probDept || e.department === probDept) && (!probSearch.trim() || plain(e.name).includes(plain(probSearch.trim()))));
  const pctOfEmp = (e: ProbationEmp) => pctEdits[codeKey(e.employee_code)] ?? savedPct[codeKey(e.employee_code)] ?? 100;
  const set = <K extends keyof PayrollSettings>(k: K, v: PayrollSettings[K]) => setDraft(prev => ({ ...prev, [k]: v }));
  const setBracket = (idx: number, patch: Partial<TaxBracket>) =>
    set("tax_brackets", draft.tax_brackets.map((b, i) => (i === idx ? { ...b, ...patch } : b)));

  const save = async () => {
    // Bậc thuế phải tăng dần, bậc cuối không giới hạn
    const caps = draft.tax_brackets.slice(0, -1).map(b => b.upto || 0);
    if (caps.some((c, i) => c <= 0 || (i > 0 && c <= caps[i - 1]))) {
      return notify("Biểu thuế: ngưỡng các bậc phải lớn hơn 0 và tăng dần.", "error");
    }
    const payload = { ...draft, tax_brackets: draft.tax_brackets.map((b, i, arr) => (i === arr.length - 1 ? { ...b, upto: null } : b)) };
    setSaving(true);
    const { data: auth } = await supabase.auth.getUser();
    const { error } = await supabase.from("payroll_settings").upsert({
      id: 1, ...payload, updated_at: new Date().toISOString(), updated_by: auth.user?.email || null,
    });
    if (error) { setSaving(false); return notify("Lỗi lưu cài đặt: " + error.message, "error"); }
    const rows = probationers.filter(e => pctEdits[codeKey(e.employee_code)] !== undefined).map(e => (
      { employee_code: e.employee_code!, employee_name: e.name, percent: pctEdits[codeKey(e.employee_code)], updated_at: new Date().toISOString() }));
    if (rows.length) {
      const { error: pErr } = await supabase.from("payroll_probation_pay").upsert(rows);
      if (pErr) { setSaving(false); return notify("Lỗi lưu tỷ lệ lương thử việc: " + pErr.message, "error"); }
    }
    setSaving(false);
    onSaved(payload);
    notify("Đã lưu cài đặt chung — bảng lương áp dụng ngay. Tháng đã chốt cần bấm \"Chốt lại\" để cập nhật.", "success");
  };


  const dirty = JSON.stringify(draft) !== JSON.stringify(settings) || Object.keys(pctEdits).length > 0;
  const money = (k: { [K in keyof PayrollSettings]: PayrollSettings[K] extends number ? K : never }[keyof PayrollSettings]) =>
    <Box suffix="đ" inputMode="numeric" value={vnd(draft[k])} onChange={e => set(k, toNum(e.target.value))} />;
  const rate = (k: "bhxh_rate" | "bhyt_rate" | "bhtn_rate" | "company_insurance_rate") =>
    <Box suffix="%" type="number" step="0.1" min="0" width="w-28" value={pctOf(draft[k])} onChange={e => set(k, (Number(e.target.value) || 0) / 100)} />;

  return (
    <div className="space-y-5">
      {/* Thanh tiêu đề + nút lưu */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/90 backdrop-blur border border-slate-200/70 shadow-sm px-5 py-3">
        <div>
          <h3 className="font-heading font-extrabold text-slate-800 text-sm">Cài đặt chung bảng lương</h3>
          <p className="text-[11px] text-slate-400 font-medium mt-0.5">Sửa một lần, áp dụng cho Tính lương, BHXH, phiếu lương. Tháng đã chốt cần bấm “Chốt lại” để cập nhật.</p>
        </div>
        <div className="flex items-center gap-2 text-xs font-bold">
          {dirty && <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-700">Chưa lưu thay đổi</span>}
          <button onClick={() => setDraft(PAYROLL_SETTINGS_DEFAULT)} className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer">
            <RotateCcw size={13} /> Về mặc định 2026
          </button>
          <button onClick={save} disabled={saving || !dirty} className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-[#005BAC] to-[#00AEEF] text-white shadow-md shadow-blue-500/20 hover:opacity-90 disabled:opacity-40 disabled:shadow-none cursor-pointer disabled:cursor-not-allowed">
            <Save size={13} /> {saving ? "Đang lưu..." : "Lưu cài đặt"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
        <div className="space-y-5">
          <Section icon={<CalendarDays size={17} />} title="Ngày công & giảm trừ" desc="Dùng chung cho tính lương và thuế TNCN">
            <Field label="Ngày công chuẩn" hint="Chia lương theo số ngày này mỗi tháng">
              <Box suffix="ngày" type="number" min="1" width="w-28" value={draft.standard_workdays} onChange={e => set("standard_workdays", Number(e.target.value) || 1)} />
            </Field>
            <Field label="Giảm trừ bản thân" hint="Mỗi tháng">{money("self_deduction")}</Field>
            <Field label="Giảm trừ mỗi người phụ thuộc" hint="Mỗi tháng">{money("dependent_deduction")}</Field>
          </Section>

          <Section icon={<ShieldCheck size={17} />} title="Tỷ lệ bảo hiểm" desc="Phần người lao động đóng được trừ vào lương">
            <div className="grid grid-cols-3 gap-3">
              {([["BHXH", "bhxh_rate"], ["BHYT", "bhyt_rate"], ["BHTN", "bhtn_rate"]] as const).map(([label, k]) => (
                <div key={k} className="rounded-xl bg-slate-50 border border-slate-100 p-3 text-center space-y-2">
                  <div className="text-[11px] font-extrabold text-slate-500">{label}</div>
                  <Box suffix="%" type="number" step="0.1" min="0" width="w-full" value={pctOf(draft[k])} onChange={e => set(k, (Number(e.target.value) || 0) / 100)} />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between rounded-xl bg-blue-50 text-[#005BAC] px-4 py-2.5 mt-3 text-xs font-extrabold">
              Tổng người lao động đóng <span className="text-sm">{pctOf(draft.bhxh_rate + draft.bhyt_rate + draft.bhtn_rate)}%</span>
            </div>
            <div className="mt-3">
              <Field label="Doanh nghiệp đóng thêm" hint="Hiển thị ở tab Bảo hiểm xã hội">{rate("company_insurance_rate")}</Field>
            </div>
          </Section>
        </div>

        <Section icon={<Percent size={17} />} title="Biểu thuế TNCN lũy tiến (tháng)" desc="Áp cho người ký HĐLĐ chính thức. Thử việc / CTV khấu trừ 10%.">
          <div className="space-y-2">
            {draft.tax_brackets.map((b, i) => {
              const last = i === draft.tax_brackets.length - 1;
              const from = draft.tax_brackets[i - 1]?.upto || 0;
              return (
                <div key={i} className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50/50 px-3 py-2.5">
                  <span className="w-14 text-center text-[11px] font-extrabold text-[#005BAC] bg-blue-50 rounded-lg py-1.5 shrink-0">Bậc {i + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-[10px] font-bold text-slate-400 uppercase mb-1">{last ? `Trên ${vnd(from)} đ` : `Từ ${vnd(from)} đ đến`}</div>
                    {last
                      ? <span className="text-xs font-semibold text-slate-400">Không giới hạn</span>
                      : <Box suffix="đ" inputMode="numeric" width="w-full" value={vnd(b.upto || 0)} onChange={e => setBracket(i, { upto: toNum(e.target.value) })} />}
                  </div>
                  <div className="shrink-0">
                    <div className="text-[10px] font-bold text-slate-400 uppercase mb-1 text-right">Thuế suất</div>
                    <Box suffix="%" type="number" step="0.5" min="0" width="w-24" value={pctOf(b.rate)} onChange={e => setBracket(i, { rate: (Number(e.target.value) || 0) / 100 })} />
                  </div>
                </div>
              );
            })}
          </div>
        </Section>
      </div>

      <Section icon={<Wallet size={17} />} title="Phụ cấp">
        <Field label="Tiền ăn" hint="Đơn giá × số ngày có mặt văn phòng (không tính online, phép, lễ, công tác; nửa buổi làm + nửa buổi phép = 1 ngày)">
          {money("lunch_per_day")}
        </Field>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 pt-4">
          {(Object.keys(ALLOWANCE_TIER_LABEL) as AllowanceTier[]).map(t => (
            <div key={t} className={`rounded-xl border p-4 space-y-3 ${TIER_BG[t]}`}>
              <div className="text-xs font-extrabold text-slate-700 leading-snug min-h-8">{ALLOWANCE_TIER_LABEL[t]}</div>
              <div>
                <div className="text-[10px] font-bold text-slate-400 uppercase mb-1">Xăng xe / tháng</div>
                <Box suffix="đ" inputMode="numeric" width="w-full" value={vnd(draft[`fuel_${t}`])} onChange={e => set(`fuel_${t}`, toNum(e.target.value))} />
              </div>
              <div>
                <div className="text-[10px] font-bold text-slate-400 uppercase mb-1">Điện thoại / tháng</div>
                <Box suffix="đ" inputMode="numeric" width="w-full" value={vnd(draft[`phone_${t}`])} onChange={e => set(`phone_${t}`, toNum(e.target.value))} />
              </div>
            </div>
          ))}
        </div>
      </Section>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-start">
        <Section icon={<UserCheck size={17} />} title="Phụ cấp thử việc / CTV" desc="Thử việc, cộng tác viên khấu trừ thuế 10%">
          <Field label="Hưởng phụ cấp xăng xe + điện thoại" hint="Tắt: bỏ 2 khoản này, tiền ăn vẫn tính">
            <Toggle checked={draft.probation_allowances} onChange={v => set("probation_allowances", v)} />
          </Field>
        </Section>

        <Section icon={<Percent size={17} />} title="Tỷ lệ hưởng lương" desc="Tùy thỏa thuận từng người" className="xl:col-span-2">
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <span className={`inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/60 px-3 w-64 ${FOCUS}`}>
              <Search size={13} className="text-slate-400 shrink-0" />
              <input value={probSearch} onChange={e => setProbSearch(e.target.value)} placeholder="Tìm tên nhân viên..." className="w-full bg-transparent py-2 text-xs font-semibold outline-none" />
            </span>
            <select value={probDept} onChange={e => setProbDept(e.target.value)} className={`rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs font-semibold text-slate-700 outline-none cursor-pointer w-56 ${FOCUS}`}>
              <option value="">Tất cả phòng ban / BĐH</option>
              {probDepts.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
        <div className="rounded-xl border border-slate-100 divide-y divide-slate-100 overflow-hidden">
          {probVisible.map(e => {
            const k = codeKey(e.employee_code), v = pctOfEmp(e);
            const setV = (n: number) => setPctEdits(prev => ({ ...prev, [k]: Math.min(100, Math.max(1, n || 100)) }));
            return (
              <div key={k} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50/60">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-full bg-amber-100 text-amber-700 font-extrabold text-xs flex items-center justify-center shrink-0">{e.name.trim().charAt(0).toUpperCase()}</span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-800 truncate">{e.name}</div>
                    <div className="text-[11px] text-slate-400 font-medium truncate">{e.employee_code}{e.department ? ` · ${e.department}` : ""}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="inline-flex gap-1.5 text-xs font-bold">
                    {([[100, "bg-emerald-500 text-white", "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"], [85, "bg-amber-500 text-white", "bg-amber-50 text-amber-700 hover:bg-amber-100"]] as const).map(([n, on, off]) => (
                      <button key={n} onClick={() => setV(n)} className={`px-3 py-1.5 rounded-lg cursor-pointer transition-colors ${v === n ? on : off}`}>{n}%</button>
                    ))}
                  </div>
                  <Box suffix="%" type="number" min="1" max="100" width="w-24" value={v} onChange={e2 => setV(Number(e2.target.value))} />
                </div>
              </div>
            );
          })}
          {!probVisible.length && (
            <div className="py-8 text-center text-xs font-semibold text-slate-400">
              {probationers.length ? "Không có người khớp bộ lọc." : "Hiện không có ai thử việc / cộng tác viên."}
            </div>
          )}
        </div>
        </Section>
      </div>
    </div>
  );
}
