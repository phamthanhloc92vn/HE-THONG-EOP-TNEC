// Kiểm công thức lương/thuế: node scripts/payroll.test.mjs  (Node ≥ 22.18 tự bỏ kiểu TS)
import assert from "node:assert/strict";
import { PAYROLL_SETTINGS_DEFAULT as ST, progressiveTax, computePayslip, computeAllowances, isFlatTaxContract } from "../lib/payroll.ts";

// Ví dụ infographic thuế TNCN 2027: tính thuế 16,1tr = 10tr×5% + 6,1tr×10% = 1.110.000
assert.equal(progressiveTax(16_100_000, ST.tax_brackets), 1_110_000);
assert.equal(progressiveTax(0, ST.tax_brackets), 0);
assert.equal(progressiveTax(10_000_000, ST.tax_brackets), 500_000);
assert.equal(progressiveTax(30_000_000, ST.tax_brackets), 2_500_000);
assert.equal(progressiveTax(120_000_000, ST.tax_brackets), 500_000 + 2_000_000 + 6_000_000 + 12_000_000 + 7_000_000);

// Cùng ví dụ đi qua computePayslip: thu nhập 42tr, BH 4,2tr (lương đóng 40tr × 10,5%), 1 người phụ thuộc
const full = { baseSalary: 40_000_000, performanceBonus: 2_000_000, workdays: 26, holidays: 0, lunch: 0, fuel: 0, phone: 0, dependents: 1, otTaxFree: 0, otTaxable: 0, backPay: 0, clawback: 0 };
const a = computePayslip(full, ST);
assert.equal(a.gross, 42_000_000);
assert.equal(a.insurance, 4_200_000);
assert.equal(a.taxable, 16_100_000);
assert.equal(a.tax, 1_110_000);
assert.equal(a.net, 42_000_000 - 4_200_000 - 1_110_000);

// Không cờ flatTax -> y hệt trước đây (lũy tiến)
assert.deepEqual(computePayslip({ ...full, flatTax: false }, ST), a);

// Khấu trừ 10%: trên toàn bộ thu nhập chịu thuế, không giảm trừ gia cảnh / bảo hiểm
const f = computePayslip({ ...full, flatTax: true }, ST);
assert.equal(f.taxable, 42_000_000);
assert.equal(f.tax, 4_200_000);
assert.equal(f.selfDeduction, 0);
assert.equal(f.dependentDeduction, 0);
assert.equal(f.net, 42_000_000 - 4_200_000 - 4_200_000);

// Tiền cơm và tăng ca miễn thuế không bị 10%: gross 10tr gồm cơm 1tr + OT miễn thuế 0,5tr -> chịu thuế 8,5tr -> 850.000
const g = computePayslip({ ...full, baseSalary: 8_500_000, performanceBonus: 0, lunch: 1_000_000, otTaxFree: 500_000, dependents: 0, flatTax: true }, ST);
assert.equal(g.gross, 10_000_000);
assert.equal(g.taxable, 8_500_000);
assert.equal(g.tax, 850_000);

// Truy thu vẫn trừ vào thực lĩnh, không ảnh hưởng thuế
const h = computePayslip({ ...full, clawback: 100_000, flatTax: true }, ST);
assert.equal(h.tax, 4_200_000);
assert.equal(h.net, f.net - 100_000);

// Nhận diện loại HĐ chịu khấu trừ 10%
for (const t of ["Thử việc", "thử việc", "THU VIEC", "Cộng tác viên", "Hợp đồng cộng tác viên"]) assert.equal(isFlatTaxContract(t), true, t);
for (const t of ["Không xác định thời hạn", "Xác định thời hạn", "1 năm", "2 năm", "3 năm", "", null, undefined]) assert.equal(isFlatTaxContract(t), false, String(t));

// Thử việc hưởng 85% (ca Phạm Thành Lộc T11/2026: 25/26 công, CB 5,7tr, HQCV 23tr, cơm 595k + xăng 100k + ĐT 300k)
const loc = { baseSalary: 5_700_000, performanceBonus: 23_000_000, workdays: 25, holidays: 0, lunch: 595_000, fuel: 100_000, phone: 300_000, dependents: 0, otTaxFree: 0, otTaxable: 0, backPay: 0, clawback: 0, flatTax: true };
const l100 = computePayslip(loc, ST);
assert.deepEqual([l100.basePay, l100.bonusPay, l100.gross, l100.tax, l100.net], [5_480_769, 22_115_385, 28_591_154, 2_799_615, 25_193_039]);
assert.deepEqual(computePayslip({ ...loc, payRate: 1 }, ST), l100);
const l85 = computePayslip({ ...loc, payRate: 0.85 }, ST);
assert.equal(l85.basePay, 4_658_654);   // 5.480.769,23 × 85%
assert.equal(l85.bonusPay, 18_798_077); // 22.115.384,62 × 85%
assert.equal(l85.gross, 24_451_731);    // phụ cấp 995.000 không nhân 85%
assert.equal(l85.insurance, 598_500);   // bảo hiểm tính trên lương HĐ, không đổi
assert.equal(l85.taxable, 23_856_731);
assert.equal(l85.tax, 2_385_673);
assert.equal(l85.net, 21_467_558);
// Phòng KPI: thưởng KPI cũng nhân tỷ lệ hưởng
assert.equal(computePayslip({ ...loc, kpiBonus: 10_000_000, payRate: 0.85 }, ST).bonusPay, 8_500_000);

// Công tắc phụ cấp xăng/ĐT cho người thử việc: tắt -> 0, cơm vẫn giữ; bật hoặc không thử việc -> như cũ
const on = { ...ST, probation_allowances: true }, off = { ...ST, probation_allowances: false };
assert.deepEqual(computeAllowances(off, "staff", 17, true), { lunch: 595_000, fuel: 0, phone: 0 });
assert.deepEqual(computeAllowances(on, "staff", 17, true), { lunch: 595_000, fuel: 100_000, phone: 100_000 });
assert.deepEqual(computeAllowances(off, "staff", 17, false), { lunch: 595_000, fuel: 100_000, phone: 100_000 });

console.log("payroll.test: OK");
