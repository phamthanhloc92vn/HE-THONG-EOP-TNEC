"use client";

import { apiFetch } from "@/lib/apiClient";
import { useState, useEffect, useMemo, useRef } from "react";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import { supabase } from "@/lib/supabase";
import { fetchTenantConfig } from "@/lib/tenantConfig";
import { isResignedRow } from "@/lib/resigned";
import { useCurrentUser } from "@/lib/useCurrentUser";
import { isHrDept, isDirectorRole } from "@/lib/access";
import { normalizeName } from "@/lib/approvers";
import { useDepartments } from "@/lib/departments";
import { useProjectCatalog } from "@/lib/projectCatalog";
import TaskTrackingPanel from "@/components/TaskTrackingPanel";
import TaskCommentPanel from "@/components/TaskCommentPanel";
import TaskKpiPanel from "@/components/TaskKpiPanel";
import { groupProgress } from "@/lib/taskKpi";
import {
  Calendar,
  Paperclip,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Search,
  User,
  ArrowUpDown,
  X,
  Loader2,
  ChevronDown,
  ChevronRight,
  Users,
  Filter,
  CheckCircle2,
  Building2,
  Trash2,
  Download,
  Target
} from "lucide-react";
import Link from "next/link";
import TaskAttachmentField from "@/components/TaskAttachmentField";
import {
  TaskFile, parseTaskFiles, uploadTaskFile, resolveTaskFileUrl, removeTaskFile,
  isAllowedTaskFile, isImageName, humanSize, TASK_FILE_MAX_BYTES,
} from "@/lib/taskFiles";
import { logTaskActivity } from "@/lib/taskActivity";

// Một dòng trong "Danh sách nhân viên" — gốc để suy ra task thuộc phòng nào.
interface EmployeeRef {
  id: string;
  name: string;
  department?: string | null;
  role?: string | null;
  email?: string | null;
}

interface Task {
  id: string;
  title: string;
  priority: string;
  assignee: string;
  due_date: string;
  progress: number;
  /** SỐ ĐẾM để hiện cái kẹp giấy trên thẻ — không phải danh sách tệp. */
  attachments: number;
  /** Tệp thật đính kèm (migration 043). */
  attachment_files: TaskFile[];
  comments: number;
  status: string;
  description?: string;
  start_date?: string;
  link?: string;
  notes?: string;
  // 4 trường của công ty xây dựng (migration 037). Đều tuỳ chọn: task cũ tạo
  // trước migration không có 4 cột này, và form vẫn cho bỏ trống.
  // Mã + tên dự án lưu SONG SONG dạng text, cố ý không dùng khoá ngoại — đổi
  // tên dự án trong danh mục không được sửa ngược tên đã ghi trên task cũ.
  project_code?: string | null;
  project_name?: string | null;
  work_group?: string | null;
  work_source?: string | null;
  // Trạng thái THEO DÕI (migration 039), tách khỏi `status`: status quyết định
  // task nằm ở cột nào, cột này chỉ nói việc theo dõi còn chạy hay đã xong.
  tracking_status?: string | null;
  // KPI (migration 164) — xem lib/taskKpi.ts và components/TaskKpiPanel.tsx.
  submitted_at?: string | null;
  parent_id?: string | null;
  kpi_weight?: number | null;
  kpi_hold?: boolean;
  kpi_hold_reason?: string | null;
  is_group?: boolean;
}

// Trưởng phòng / Phó phòng / Tổ trưởng — quản lý cấp phòng: thấy cả phòng mình,
// và khi họ giao việc cho người khác thì hệ thống gửi email báo nhân viên.
// Quản lý cấp đơn vị — hai khối ĐỐI XỨNG NHAU, quyền như nhau:
//   Khối Văn phòng : Trưởng phòng / Phó phòng / Tổ trưởng
//   Khối Dự án     : Chỉ huy trưởng / Chỉ huy phó / Tổ trưởng
// Thiếu hai chức danh chỉ huy thì cả Ban điều hành dự án không giao được việc và
// không nhận được email khi giao — trong khi họ quản lý y hệt trưởng/phó phòng.
const isDeptManagerRole = (role?: string | null) => {
  const r = normalizeName(role || "");
  return (
    r.includes("truong phong") || r.includes("pho phong") ||
    r.includes("pho truong phong") || r.includes("quyen truong phong") ||
    r.includes("chi huy truong") || r.includes("chi huy pho") ||
    r.includes("to truong")
  );
};

// Tiện ích khoảng tháng cho bộ lọc thời gian — giống hệt bộ lọc Tuyển dụng ở Trang chủ.
const monthFirstDay = (mk: string) => `${mk}-01`;
const monthLastDay = (mk: string) => {
  const [y, m] = mk.split("-").map(Number);
  return `${mk}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
};
const fmtD = (iso: string) => (iso ? iso.split("-").reverse().join("/") : "");
// Cắt phần giờ nếu cột ngày lưu dạng timestamp — so sánh chuỗi "YYYY-MM-DD" mới đúng.
const dayKey = (v?: string | null) => (v ? String(v).slice(0, 10) : "");

// Cấu hình SMTP dự phòng đọc từ trình duyệt (Cài đặt hệ thống / C&B). Email hệ thống
// trên server (SMTP_USER/SMTP_PASS) luôn được API ưu tiên trước.
const readSmtpConfig = () => ({
  user: typeof window !== "undefined" ? localStorage.getItem("tnec_cb_smtp_user") || "" : "",
  pass: typeof window !== "undefined" ? localStorage.getItem("tnec_cb_smtp_pass") || "" : "",
  host: typeof window !== "undefined" ? localStorage.getItem("tnec_cb_smtp_host") || "smtp.gmail.com" : "smtp.gmail.com",
  port: typeof window !== "undefined" ? Number(localStorage.getItem("tnec_cb_smtp_port")) || 465 : 465,
  secure: typeof window === "undefined" || localStorage.getItem("tnec_cb_smtp_secure") !== "false",
});

const COLUMNS = [
  { id: "planning", title: "Lập kế hoạch", color: "border-t-slate-400" },
  { id: "in_progress", title: "Đang thực hiện", color: "border-t-blue-500" },
  { id: "pending_approval", title: "Chờ phê duyệt", color: "border-t-purple-500" },
  { id: "need_revision", title: "Cần chỉnh sửa", color: "border-t-rose-500" },
  // Nhân viên xong phần việc nhưng DỰ ÁN còn theo tiếp (chờ nghiệm thu, CĐT yêu
  // cầu bổ sung...). Task kéo sang đây thì RỜI khỏi "Đã hoàn thành" — "hoàn
  // thành" nghĩa là đóng sổ hẳn, còn đây là đang theo dõi.
  // ĐỨNG TRƯỚC "Đã hoàn thành": đọc từ trái sang là đúng đường đi thật của một
  // việc, và cột đóng sổ nằm cuối hàng.
  { id: "tracking", title: "Update thông tin", color: "border-t-amber-500" },
  { id: "completed", title: "Đã hoàn thành", color: "border-t-emerald-500" },
];

const getCardStyles = (status: string) => {
  switch (status) {
    case "planning":
      return {
        bg: "bg-gradient-to-br from-slate-50/90 to-slate-100/40 border-slate-200/60 border-l-4 border-l-slate-400",
        title: "text-slate-800",
        shadow: "shadow-sm hover:shadow-md hover:shadow-slate-200/40",
      };
    case "in_progress":
      return {
        bg: "bg-gradient-to-br from-blue-50/60 to-sky-50/20 border-blue-200/45 border-l-4 border-l-blue-500",
        title: "text-blue-950",
        shadow: "shadow-sm shadow-blue-500/5 hover:shadow-md hover:shadow-blue-500/10",
      };
    case "pending_approval":
      return {
        bg: "bg-gradient-to-br from-purple-50/60 to-fuchsia-50/20 border-purple-200/45 border-l-4 border-l-purple-500",
        title: "text-purple-950",
        shadow: "shadow-sm shadow-purple-500/5 hover:shadow-md hover:shadow-purple-500/10",
      };
    case "need_revision":
      return {
        bg: "bg-gradient-to-br from-rose-50/65 to-pink-50/20 border-rose-200/45 border-l-4 border-l-rose-500",
        title: "text-rose-950",
        shadow: "shadow-sm shadow-rose-500/5 hover:shadow-md hover:shadow-rose-500/10",
      };
    case "completed":
      return {
        bg: "bg-gradient-to-br from-emerald-50/60 to-teal-50/20 border-emerald-200/45 border-l-4 border-l-emerald-500",
        title: "text-emerald-950",
        shadow: "shadow-sm shadow-emerald-500/5 hover:shadow-md hover:shadow-emerald-500/10",
      };
    case "tracking":
      return {
        bg: "bg-gradient-to-br from-amber-50/60 to-orange-50/20 border-amber-200/45 border-l-4 border-l-amber-500",
        title: "text-amber-950",
        shadow: "shadow-sm shadow-amber-500/5 hover:shadow-md hover:shadow-amber-500/10",
      };
    default:
      return {
        bg: "bg-white border-slate-200/40 border-l-4 border-l-slate-400",
        title: "text-slate-800",
        shadow: "shadow-sm",
      };
  }
};

export default function TaskManagementPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  // Danh tính người dùng — hook chung (thay khối allowed_users + employees +
  // fetchApprovalPermissions từng copy-paste ở mỗi trang).
  const user = useCurrentUser();
  const currentUser = user.authenticated ? user : null;
  const perms = user.perms;
  
  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  // NHIỀU người nhận: điền form một lần, hệ thống tạo mỗi người MỘT việc riêng
  // (xem handleCreateTask). Không nhét nhiều tên vào chung một ô `assignee`:
  // phòng ban của việc được tra ngược từ tên người nhận (findEmployeeByName ở
  // luật lọc bên dưới), chuỗi ghép nhiều tên tra không ra ai và việc sẽ biến
  // mất khỏi bảng của Trưởng phòng.
  const [newAssignees, setNewAssignees] = useState<string[]>([]);
  const [newPriority, setNewPriority] = useState("Trung bình");
  const [newDueDate, setNewDueDate] = useState("");
  const [newProgress, setNewProgress] = useState(0);
  const [newDescription, setNewDescription] = useState("");
  const [newStatus, setNewStatus] = useState("planning");
  const [newStartDate, setNewStartDate] = useState(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  });
  const [newLink, setNewLink] = useState("");
  const [newNotes, setNewNotes] = useState("");
  // Tệp đính kèm (migration 043). Tải lên NGAY lúc chọn chứ không đợi bấm "Tạo
  // Task": có vậy mới báo được ngay tệp quá nặng / sai định dạng, thay vì để
  // người dùng điền hết form rồi mới đổ lỗi ở bước cuối.
  const [newFiles, setNewFiles] = useState<TaskFile[]>([]);
  const [editFiles, setEditFiles] = useState<TaskFile[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [fileErr, setFileErr] = useState("");
  // Khoá nút trong lúc ghi task xuống DB. Mạng chậm là cú bấm thứ hai lọt vào
  // trước khi cú thứ nhất ghi xong -> một loạt task trùng. Email báo đã tách ra
  // chạy ngầm nên khoảng khoá này chỉ còn đúng thời gian ghi DB.
  const [creatingTask, setCreatingTask] = useState(false);
  // Chốt chặn thật nằm ở ref chứ không ở state: hai cú bấm sát nhau có thể lọt
  // vào cùng một nhịp trước khi React vẽ lại và khoá được cái nút.
  const creatingTaskRef = useRef(false);
  // Khung xem tệp giữa màn hình. Giữ luôn URL đã ký để không phải ký lại mỗi
  // lần React vẽ lại.
  const [preview, setPreview] = useState<{ file: TaskFile; url: string } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  // 4 trường dự án/phân loại. Ô dự án lưu theo MÃ (khoá chọn), tên suy ra từ mã
  // lúc lưu — không giữ 2 state dễ lệch nhau.
  const [newProjectCode, setNewProjectCode] = useState("");
  const [newWorkGroup, setNewWorkGroup] = useState("");
  const [newWorkSource, setNewWorkSource] = useState("");
  const [isAiSuggesting, setIsAiSuggesting] = useState(false);
  const [employeesList, setEmployeesList] = useState<EmployeeRef[]>([]);

  // Ô "Người nhận" — picker có ô tìm kiếm, dựng theo đúng ô "Nhân viên tham dự"
  // ở trang Đăng ký phòng họp / xe để hai màn hình nhìn giống nhau.
  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [showAssigneeDropdown, setShowAssigneeDropdown] = useState(false);
  const assigneePickerRef = useRef<HTMLDivElement>(null);

  // Bộ lọc thời gian của bảng Kanban — mặc định THÁNG HIỆN TẠI, cho phép chỉnh
  // từ ngày / đến ngày. Dựng theo đúng bộ lọc Tuyển dụng ở Trang chủ.
  const nowD = new Date();
  const currentMonthKey = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, "0")}`;
  // Ngày hôm nay theo giờ máy người dùng — dùng để bật cảnh báo đỏ "đến hạn hôm nay".
  const todayKey = `${currentMonthKey}-${String(nowD.getDate()).padStart(2, "0")}`;
  // Ngày mai — bật cảnh báo VÀNG "sắp đến hạn" (trước hạn 1 ngày). Phải dựng qua
  // Date rồi format lại, không được cộng 1 vào chuỗi ngày: cộng thẳng là sai bét
  // ở cuối tháng (31 -> 32) và cuối năm (31/12 -> 32/12).
  const tomorrowD = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() + 1);
  const tomorrowKey = `${tomorrowD.getFullYear()}-${String(tomorrowD.getMonth() + 1).padStart(2, "0")}-${String(tomorrowD.getDate()).padStart(2, "0")}`;
  const [taskMonth, setTaskMonth] = useState<string>(currentMonthKey);
  const [taskFrom, setTaskFrom] = useState<string>(monthFirstDay(currentMonthKey));
  const [taskTo, setTaskTo] = useState<string>(monthLastDay(currentMonthKey));
  const [showDateFilter, setShowDateFilter] = useState(false);

  // Bộ lọc Phòng ban / Ban điều hành — mượn nguyên từ trang Danh sách nhân viên.
  // Danh mục đọc từ bảng `departments` nên thêm/bớt phòng chỉ cần sửa dữ liệu.
  const { phongBan: DEPARTMENTS, bdh: BDH_OPTIONS } = useDepartments();
  const [filterDept, setFilterDept] = useState("all");
  const [filterBdh, setFilterBdh] = useState("all");

  // Lọc theo mức ưu tiên (Cao / Trung bình / Thấp) — hiện với MỌI tài khoản,
  // khác hai ô trên vốn chỉ dành cho người xem được toàn công ty.
  const [filterPriority, setFilterPriority] = useState("all");

  // Lọc theo dự án — cũng hiện với MỌI tài khoản. Giá trị đặc biệt "__none__"
  // để soi riêng nhóm việc không gắn dự án nào.
  const [filterProject, setFilterProject] = useState("all");

  // Nút "Tải công việc hoàn thành" — khoá trong lúc dựng file.
  const [exportingDone, setExportingDone] = useState(false);

  // Danh mục dự án / nhóm / nguồn công việc (Cài đặt hệ thống -> Danh mục công việc).
  // Chưa chạy migration 037 thì cả 3 danh sách rỗng — form vẫn mở, chỉ là 3 ô
  // dropdown trống, không sập trang.
  const { projects, workGroups, workSources } = useProjectCatalog();
  // Chọn dự án chỉ giữ MÃ trong state; tên tra ngược từ mã lúc lưu để hai giá
  // trị không bao giờ lệch nhau.
  const projectNameOf = (code: string) => projects.find(p => p.code === code)?.name || "";

  const handleTaskMonthChange = (mk: string) => {
    if (!mk) return;
    setTaskMonth(mk);
    setTaskFrom(monthFirstDay(mk));
    setTaskTo(monthLastDay(mk));
  };

  // Edit Modal State
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  // Popup xác nhận xoá công việc — thay window.confirm, hiện giữa màn hình.
  const [deleteTaskId, setDeleteTaskId] = useState<string | null>(null);
  // Nút "Xóa task" (chỉ Admin): xoá hàng loạt các thẻ đang hiện theo bộ lọc.
  const [showBulkDelete, setShowBulkDelete] = useState(false);
  const [deletingTask, setDeletingTask] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editAssignee, setEditAssignee] = useState("");
  const [editPriority, setEditPriority] = useState("Trung bình");
  const [editDueDate, setEditDueDate] = useState("");
  const [editProgress, setEditProgress] = useState(0);
  const [editDescription, setEditDescription] = useState("");
  const [editStatus, setEditStatus] = useState("planning");
  const [editStartDate, setEditStartDate] = useState("");
  const [editLink, setEditLink] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editProjectCode, setEditProjectCode] = useState("");
  const [editWorkGroup, setEditWorkGroup] = useState("");
  const [editWorkSource, setEditWorkSource] = useState("");

  // Drag State
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  // Thẻ vừa được kéo vào "Đã hoàn thành" — dùng để bật hiệu ứng chúc mừng
  const [justCompletedId, setJustCompletedId] = useState<string | null>(null);

  // Grouped columns: collapse tasks that share the same assignee (name or department)
  // Gom theo người nhận ở TẤT CẢ các cột. Trước chỉ gom ở "planning"/"completed",
  // nên 4 cột còn lại trải thẻ ra rất dài — cột "Đang thực hiện" 23 việc phải
  // cuộn mãi mới hết. Nhóm 1 việc vẫn hiện thẻ bình thường, từ 2 việc trở lên
  // mới cụp thành một dòng tên bấm để mở.
  // Vẫn giữ dạng Set thay vì bỏ hẳn điều kiện: thêm cột mới sau này mà muốn
  // KHÔNG gom thì chỉ việc không khai vào đây.
  const GROUPED_COLUMNS = new Set([
    "planning", "in_progress", "pending_approval", "need_revision", "completed", "tracking",
  ]);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const toggleGroup = (key: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Fetch Tasks from Supabase
  const fetchTasks = async () => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from("tasks")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;
      
      if (data) {
        // Auto-migrate old VPP task statuses (runs under authenticated user session)
        const vppTasksToMigrate = data.filter((t: any) => 
          t.title.toLowerCase().startsWith("vpp:") && 
          (t.status === "pending_approval" || t.status === "completed")
        );

        if (vppTasksToMigrate.length > 0) {
          console.log("Auto-migrating old VPP task statuses in tasks page...", vppTasksToMigrate.length);
          for (const t of vppTasksToMigrate) {
            const newStatus = t.status === "pending_approval" ? "Chờ duyệt" : "Hoàn thành";
            let notesObj: any = {};
            try {
              notesObj = JSON.parse(t.notes || "{}");
            } catch (e) {}
            notesObj.frequency = notesObj.frequency || "Cấp phát";

            await supabase
              .from("tasks")
              .update({ status: newStatus, notes: JSON.stringify(notesObj) })
              .eq("id", t.id);
          }
          // Re-fetch tasks after migration
          setTimeout(() => {
            fetchTasks();
          }, 500);
          return;
        }

        // Map database fields to interface
        const mappedTasks = data.map((t: any) => ({
          id: t.id,
          title: t.title,
          priority: t.priority || "Trung bình",
          assignee: t.assignee || "Chưa phân công",
          due_date: t.due_date || "",
          progress: t.progress || 0,
          attachments: t.attachments || 0,
          attachment_files: parseTaskFiles(t.attachment_files),
          comments: t.comments || 0,
          status: t.status || "planning",
          description: t.description || "",
          start_date: t.start_date || "",
          link: t.link || "",
          notes: t.notes || "",
          // Hàm này ánh xạ TAY từng cột, nên thêm cột vào bảng `tasks` mà quên
          // khai ở đây là dữ liệu lưu xuống DB đúng nhưng đọc lên luôn rỗng —
          // đúng lỗi đã dính với 4 trường dự án/phân loại. Thêm cột mới cho
          // `tasks` thì nhớ khai thêm một dòng ở đây.
          project_code: t.project_code || "",
          project_name: t.project_name || "",
          work_group: t.work_group || "",
          work_source: t.work_source || "",
          tracking_status: t.tracking_status || "active",
          submitted_at: t.submitted_at || null,
          parent_id: t.parent_id || null,
          kpi_weight: t.kpi_weight ?? null,
          kpi_hold: !!t.kpi_hold,
          kpi_hold_reason: t.kpi_hold_reason || null,
          is_group: !!t.is_group,
        }));
        setTasks(mappedTasks);
      }
    } catch (error) {
      console.error("Error fetching tasks:", error);
    } finally {
      setLoading(false);
    }
  };

  const fetchEmployeesList = async () => {
    try {
      // Lấy kèm phòng ban + chức danh: "Danh sách nhân viên" là GỐC để biết task
      // thuộc phòng nào và ai là Trưởng/Phó phòng/Tổ trưởng của phòng đó.
      //
      // Đọc cấu hình bằng fetchTenantConfig (không dùng hook) để không phụ thuộc
      // thứ tự render — hàm này có cache nên không phát sinh truy vấn thừa.
      const cfg = await fetchTenantConfig();
      const { data, error } = await supabase
        .from("employees_directory")
        .select("*")
        .order("name", { ascending: true });
      if (data) {
        // Bật công tắc ở Danh sách nhân viên -> ô "Người nhận" thôi liệt kê người đã nghỉ
        const rows = cfg.hide_resigned_in_pickers ? data.filter(e => !isResignedRow(e)) : data;
        setEmployeesList(rows as EmployeeRef[]);
      }
    } catch (err) {
      console.error("Error fetching employees list:", err);
    }
  };

  const handleAiSuggest = async () => {
    if (!newTitle) {
      alert("Vui lòng nhập Tên công việc trước khi tạo mô tả bằng AI!");
      return;
    }
    
    setIsAiSuggesting(true);
    try {
      const key = localStorage.getItem("openai_api_key");
      const headers: any = { "Content-Type": "application/json" };
      if (key) {
        headers["Authorization"] = `Bearer ${key}`;
      }
      
      const res = await apiFetch("/api/suggest-task-desc", {
        method: "POST",
        headers,
        body: JSON.stringify({ title: newTitle }),
      });
      
      const data = await res.json();
      if (data.error) {
        alert(data.error);
      } else if (data.description) {
        setNewDescription(data.description);
      }
    } catch (err) {
      console.error(err);
      alert("Lỗi kết nối khi gọi AI!");
    } finally {
      setIsAiSuggesting(false);
    }
  };

  // ─── SỐ Ý KIẾN TRAO ĐỔI TRÊN THẺ (migration 057) ───
  // Thẻ Kanban đã vẽ sẵn biểu tượng 💬 theo `tasks.comments` từ lâu, nhưng cột
  // đó chưa ai ghi nên luôn bằng 0. CỐ Ý không ghi ngược vào `tasks.comments`:
  // người bình luận có thể KHÔNG có quyền UPDATE task của người khác, ghi vào
  // sẽ hỏng im lặng. Đếm ở đây bằng MỘT truy vấn duy nhất — RLS của
  // task_comments đã lọc sẵn, nên chỉ về những việc mình được thấy.
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({});

  const fetchCommentCounts = async () => {
    try {
      const { data, error } = await supabase.from("task_comments").select("task_id");
      if (error) throw error;
      const counts: Record<string, number> = {};
      (data || []).forEach((r: any) => {
        counts[r.task_id] = (counts[r.task_id] || 0) + 1;
      });
      setCommentCounts(counts);
    } catch (err) {
      // Chưa chạy migration 057 -> bảng chưa tồn tại. Bảng Kanban vẫn phải chạy.
      console.warn("Không đếm được số ý kiến trao đổi:", err);
    }
  };

  useEffect(() => {
    fetchTasks();
    fetchEmployeesList();
    fetchCommentCounts();
  }, []);

  // Bấm ra ngoài thì đóng dropdown "Người nhận"
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (assigneePickerRef.current && !assigneePickerRef.current.contains(e.target as Node)) {
        setShowAssigneeDropdown(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  // Handle Drag Start
  const handleDragStart = (e: React.DragEvent, id: string) => {
    setDraggedTaskId(id);
    e.dataTransfer.setData("text/plain", id);
  };

  // Handle Drop
  const handleDrop = async (e: React.DragEvent, columnId: string) => {
    e.preventDefault();
    const taskId = draggedTaskId || e.dataTransfer.getData("text/plain");
    if (!taskId) return;

    const isCompleting = columnId === "completed";

    // Chỉ Trưởng phòng / Phó phòng / Tổ trưởng / Admin được kết luận công việc
    // đã xong — nhân viên tự kéo vào "Đã hoàn thành" sẽ bị chặn.
    // Cột "Update thông tin" thì MỌI tài khoản được kéo vào (user mở 02/10/2026):
    // nhân viên tự đưa việc sang diện theo dõi tiếp, không cần chờ cấp quản lý.
    if (isCompleting && !canManageTasks) {
      alert(
        'Chỉ Trưởng phòng, Phó phòng, Tổ trưởng hoặc Admin mới được chuyển công việc sang "Đã hoàn thành".\n\n' +
        "Bạn hãy cập nhật tiến độ và chuyển sang \"Chờ phê duyệt\" để cấp quản lý xác nhận."
      );
      setDraggedTaskId(null);
      return;
    }

    // Vào cột hoàn thành thì tiến độ tự nhảy 100%
    const patch = isCompleting ? { status: columnId, progress: 100 } : { status: columnId };

    // Optimistic UI Update
    setTasks(prev => prev.map(t => (t.id === taskId ? { ...t, ...patch } : t)));
    if (isCompleting) {
      // Bật hiệu ứng chúc mừng trên thẻ vừa hoàn thành, tự tắt sau ~1.4s
      setJustCompletedId(taskId);
      setTimeout(() => setJustCompletedId(cur => (cur === taskId ? null : cur)), 1400);
    }

    // Update in Supabase
    try {
      const { error } = await supabase
        .from("tasks")
        .update(patch)
        .eq("id", taskId);

      if (error) throw error;
      logTaskActivity("update");
    } catch (err) {
      console.error("Error updating task status:", err);
      // Rollback on error
      fetchTasks();
    } finally {
      setDraggedTaskId(null);
    }
  };

  // ─── Tệp đính kèm ───
  // Dùng chung cho form Tạo và form Sửa: `setList` quyết định đổ vào ô nào.
  // Chặn dung lượng / định dạng NGAY TRƯỚC khi gọi mạng — bucket cũng chặn
  // (migration 043) nhưng để tệp 50MB bò lên mạng rồi mới bị trả về thì người
  // dùng ngồi đợi vô ích.
  const handlePickFiles = async (
    files: FileList | null,
    setList: React.Dispatch<React.SetStateAction<TaskFile[]>>
  ) => {
    if (!files || files.length === 0) return;
    setFileErr("");
    setUploadingFile(true);
    const problems: string[] = [];
    try {
      for (const file of Array.from(files)) {
        if (!isAllowedTaskFile(file)) {
          problems.push(`"${file.name}" không phải ảnh hoặc PDF`);
          continue;
        }
        if (file.size > TASK_FILE_MAX_BYTES) {
          problems.push(`"${file.name}" nặng ${humanSize(file.size)} (tối đa 2MB)`);
          continue;
        }
        try {
          const uploaded = await uploadTaskFile(file);
          setList(prev => [...prev, uploaded]);
          logTaskActivity("upload");
        } catch (err: any) {
          problems.push(err?.message || String(err));
        }
      }
    } finally {
      setUploadingFile(false);
    }
    if (problems.length > 0) setFileErr(problems.join(" · "));
  };

  // Gỡ tệp khỏi danh sách.
  // `purge` = có xoá luôn tệp trong kho hay không:
  //   form TẠO  -> true, tệp vừa tải lên, chưa việc nào dùng, xoá cho sạch kho.
  //   form SỬA  -> FALSE. Giao một việc cho 3 người là 3 dòng task cùng trỏ vào
  //               MỘT tệp; xoá tệp khi gỡ khỏi một dòng sẽ làm hỏng 2 dòng kia.
  //               Tệp mồ côi nằm lại trong kho không ảnh hưởng ai.
  const handleRemoveFile = (
    file: TaskFile,
    setList: React.Dispatch<React.SetStateAction<TaskFile[]>>,
    purge: boolean
  ) => {
    setList(prev => prev.filter(f => f.path !== file.path));
    if (purge) removeTaskFile(file.path);
  };

  // Esc đóng khung xem tệp. Chỉ gắn khi khung đang mở, và đóng ĐÚNG khung xem
  // chứ không đụng tới modal Tạo/Sửa nằm dưới.
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPreview(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [preview]);

  // Bỏ dở form Tạo: DỌN LUÔN tệp đã lỡ tải lên. Không dọn thì tệp vừa nằm mồ
  // côi trong kho, vừa còn nguyên trong danh sách khi mở lại form -> đính nhầm
  // vào công việc kế tiếp.
  const closeCreateModal = () => {
    newFiles.forEach(f => removeTaskFile(f.path));
    setNewFiles([]);
    setFileErr("");
    setIsModalOpen(false);
  };

  // Xem tệp NGAY GIỮA MÀN HÌNH thay vì mở tab mới: đang điền dở form mà nhảy
  // sang tab khác thì mất mạch, quay lại còn phải tìm đúng cửa sổ.
  // Bucket riêng tư nên phải ký link theo phiên đăng nhập — ký trước rồi mới mở
  // khung xem, để lỗi hết quyền / tệp đã xoá báo ngay chứ không hiện khung trắng.
  const handleOpenFile = async (file: TaskFile) => {
    setPreviewLoading(true);
    try {
      const url = await resolveTaskFileUrl(file.path);
      if (!url) {
        alert(`Không mở được "${file.name}".\nTệp có thể đã bị xoá, hoặc tài khoản của bạn không có quyền đọc kho tệp công việc.`);
        return;
      }
      setPreview({ file, url });
    } finally {
      setPreviewLoading(false);
    }
  };

  // Gửi email báo "bạn được giao việc mới". Im lặng bỏ qua khi không đủ điều kiện —
  // việc đã tạo xong rồi, lỗi email không được làm hỏng thao tác của người dùng.
  //
  // TRẢ VỀ chuỗi mô tả sự cố (hoặc "" khi êm) thay vì tự bật alert: giao một
  // lượt cho 5 người mà hỏng cả 5 thì 5 hộp thoại bật liên tiếp, người dùng
  // phải bấm OK năm lần. Nơi gọi gom lại thành MỘT hộp.
  const notifyAssignee = async (task: {
    title: string; assignee: string; priority: string;
    due_date?: string; start_date?: string; description?: string; link?: string;
  }): Promise<string> => {
    try {
      if (!currentUser) return "";

      const amIManagerOrLeader =
        currentUser.isAdmin ||
        currentUser.isDirector ||
        isDirectorRole(currentUser.department) ||
        isDeptManagerRole(currentUser.role);
      if (!amIManagerOrLeader) return ""; // nhân viên thường tự tạo việc -> không gửi

      // Giao cho chính mình -> không gửi
      const meKey = normalizeName(currentUser.name);
      const targetKey = normalizeName(task.assignee);
      if (!targetKey || targetKey === meKey) return "";

      const emp = employeesList.find(e => normalizeName(e.name) === targetKey);
      if (!emp?.email) {
        // Báo rõ thay vì im lặng — nếu không, người giao việc tưởng tính năng hỏng.
        return `${task.assignee}: chưa có email trong Danh sách nhân viên`;
      }

      const res = await apiFetch("/api/send-task-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          smtpConfig: readSmtpConfig(),
          task,
          assigneeEmails: emp.email,
          assigneeName: emp.name,
          assignedByName: currentUser.name,
          assignedByRole: currentUser.role,
          siteUrl: typeof window !== "undefined" ? window.location.origin : "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.error) return `${task.assignee}: ${data.error}`;
      return "";
    } catch (err: any) {
      return `${task.assignee}: ${err?.message || err}`;
    }
  };

  // Create Task
  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    // Đang tạo dở thì bỏ qua mọi cú bấm sau — đây là chỗ chặn task trùng.
    if (creatingTaskRef.current) return;
    if (!newTitle.trim()) {
      alert("Vui lòng điền Tên công việc!");
      return;
    }
    if (newAssignees.length === 0) {
      alert("Vui lòng chọn Người nhận!");
      return;
    }
    // Chốt lại từng tên phải có thật trong danh sách — tên gõ sai thì task không
    // hiện với ai và không gửi được email báo.
    const invalid = newAssignees.filter(n => !assignableEmployees.some(emp => emp.name === n));
    if (invalid.length > 0) {
      alert(`Người nhận không hợp lệ: ${invalid.join(", ")}\nHãy chọn tên từ danh sách gợi ý.`);
      return;
    }

    creatingTaskRef.current = true;
    setCreatingTask(true);
    try {
      // MỖI NGƯỜI MỘT DÒNG task, nội dung y hệt nhau. Mỗi người có tiến độ riêng,
      // tự kéo thẻ của mình, và mọi luật lọc quyền xem (tra phòng ban từ tên
      // người nhận) chạy nguyên như cũ.
      const rows = newAssignees.map(assigneeName => ({
        title: newTitle,
        assignee: assigneeName,
        priority: newPriority,
        due_date: newDueDate || null,
        progress: Number(newProgress),
        status: newStatus,
        description: newDescription,
        start_date: newStartDate || null,
        link: newLink,
        notes: newNotes,
        project_code: newProjectCode || null,
        project_name: projectNameOf(newProjectCode) || null,
        work_group: newWorkGroup || null,
        work_source: newWorkSource || null,
        // Cùng trỏ vào MỘT tệp trong kho — không nhân bản tệp cho từng người.
        attachment_files: newFiles,
        attachments: newFiles.length,
      }));

      const { error } = await supabase.from("tasks").insert(rows);

      if (error) throw error;

      // Chốt lại nội dung thư TRƯỚC khi reset form, vì phần gửi mail chạy ngầm
      // sau khi các ô nhập đã bị xoá trắng.
      const mailRecipients = [...newAssignees];
      const mailContent = {
        title: newTitle,
        priority: newPriority,
        due_date: newDueDate,
        start_date: newStartDate,
        description: newDescription,
        link: newLink,
      };

      // Reset Form & Close Modal
      setNewTitle("");
      setNewAssignees([]);
      setNewFiles([]);
      setFileErr("");
      setAssigneeSearch("");
      setShowAssigneeDropdown(false);
      setNewPriority("Trung bình");
      setNewDueDate("");
      setNewProgress(0);
      setNewDescription("");
      setNewStatus("planning");
      setNewLink("");
      setNewNotes("");
      setNewProjectCode("");
      setNewWorkGroup("");
      setNewWorkSource("");
      setIsModalOpen(false);

      // Refresh tasks
      fetchTasks();

      // ─── Báo email cho nhân viên khi CẤP QUẢN LÝ giao việc ───
      // Nhân viên tự tạo việc cho mình -> KHÔNG gửi. Chỉ gửi khi người tạo là
      // Trưởng/Phó phòng, Tổ trưởng, Ban lãnh đạo hoặc Admin, VÀ giao cho người khác.
      // Người gửi luôn là email hệ thống cấu hình ở Cài đặt hệ thống; người nhận lấy
      // email trong Danh sách nhân viên (ưu tiên email công ty).
      // Mỗi người MỘT lá thư riêng (thư xưng hô đích danh); lỗi gom về một hộp thoại.
      //
      // KHÔNG await: task đã nằm trong DB rồi, thư chỉ là báo kèm. Gửi lần lượt
      // vài người mất mấy giây — bắt người dùng ngồi nhìn cái form đơ chờ gửi thư
      // xong mới đóng là lý do trước đây họ bấm nhiều lần và tạo task trùng.
      void (async () => {
        const mailProblems: string[] = [];
        for (const assigneeName of mailRecipients) {
          const problem = await notifyAssignee({ ...mailContent, assignee: assigneeName });
          if (problem) mailProblems.push(problem);
        }
        if (mailProblems.length > 0) {
          alert(
            `Đã tạo công việc, nhưng KHÔNG gửi được email báo:\n\n` +
            mailProblems.map(p => `• ${p}`).join("\n") +
            `\n\nVào Danh sách nhân viên bổ sung email công ty cho họ để lần sau hệ thống gửi được.`
          );
        }
      })();
    } catch (err) {
      console.error("Error creating task:", err);
      alert("Lỗi khi tạo công việc!");
    } finally {
      // Mở khoá kể cả khi lỗi, để người dùng sửa rồi bấm lại được.
      creatingTaskRef.current = false;
      setCreatingTask(false);
    }
  };

  // Delete Task — mở popup xác nhận giữa màn hình (thay window.confirm).
  const handleDeleteTask = (id: string) => {
    setDeleteTaskId(id);
  };

  const confirmDeleteTask = async () => {
    if (!deleteTaskId) return;
    const id = deleteTaskId;
    try {
      setDeletingTask(true);
      const { error } = await supabase
        .from("tasks")
        .delete()
        .eq("id", id);

      if (error) throw error;
      if (editingTask?.id === id) {
        setIsEditModalOpen(false);
        setEditingTask(null);
      }
      setDeleteTaskId(null);
      fetchTasks();
    } catch (err) {
      console.error("Error deleting task:", err);
    } finally {
      setDeletingTask(false);
    }
  };

  // XOÁ HÀNG LOẠT (chỉ Admin): đúng những thẻ đang hiện trên bảng (filteredTasks —
  // đã qua tìm kiếm, tháng/khoảng ngày, dự án, phòng ban/BĐH, ưu tiên), kèm tệp
  // đính kèm. Xoá dòng CSDL TRƯỚC rồi mới xoá tệp: dòng nào không xoá được thì
  // tệp của dòng đó được giữ lại.
  const confirmBulkDelete = async () => {
    if (!currentUser?.isAdmin) return;
    const targets = filteredTasks;
    setDeletingTask(true);
    let failed = 0;
    try {
      for (let i = 0; i < targets.length; i += 100) {
        const batch = targets.slice(i, i + 100);
        const { data, error } = await supabase
          .from("tasks")
          .delete()
          .in("id", batch.map(t => t.id))
          .select("id");
        const deleted = new Set((error ? [] : data || []).map(r => r.id));
        for (const t of batch) {
          if (!deleted.has(t.id)) { failed++; continue; }
          t.attachment_files.forEach(f => removeTaskFile(f.path));
        }
      }
      if (failed) alert(`${failed}/${targets.length} công việc không xoá được nên giữ nguyên.`);
    } catch (err) {
      console.error("Error bulk deleting tasks:", err);
      alert("Lỗi khi xoá công việc: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setDeletingTask(false);
      setShowBulkDelete(false);
      fetchTasks();
    }
  };

  const handleOpenEditModal = (task: Task) => {
    setEditingTask(task);
    setEditTitle(task.title);
    setEditAssignee(task.assignee);
    setEditPriority(task.priority);
    setEditDueDate(task.due_date || "");
    setEditProgress(task.progress || 0);
    setEditDescription(task.description || "");
    setEditStatus(task.status || "planning");
    setEditStartDate(task.start_date || "");
    setEditLink(task.link || "");
    setEditNotes(task.notes || "");
    setEditProjectCode(task.project_code || "");
    setEditWorkGroup(task.work_group || "");
    setEditWorkSource(task.work_source || "");
    setEditFiles(task.attachment_files || []);
    setFileErr("");
    setIsEditModalOpen(true);
  };

  // ─── MỞ THẲNG MỘT VIỆC TỪ CHUÔNG THÔNG BÁO ───
  // Chuông ở Header trỏ về /tasks?taskId=... khi có ý kiến trao đổi mới. Đọc
  // tham số bằng window.location thay vì useSearchParams: hook đó bắt cả trang
  // phải bọc trong <Suspense>, tức phải mổ lại hàm export default của một file
  // 2400 dòng — không đáng cho một việc chỉ chạy đúng một lần lúc mở trang.
  const deepLinkDoneRef = useRef(false);
  useEffect(() => {
    if (deepLinkDoneRef.current || tasks.length === 0) return;
    const wanted = new URLSearchParams(window.location.search).get("taskId");
    if (!wanted) return;
    const found = tasks.find((t) => t.id === wanted);
    // fetchTasks() lấy TOÀN BỘ task (bộ lọc tháng chạy ở client), nên tới đây
    // mà không thấy nghĩa là việc đã bị xoá hoặc RLS không cho mình đọc.
    if (!found) return;
    deepLinkDoneRef.current = true;
    handleOpenEditModal(found);
  }, [tasks]);

  // `overrides` phục vụ nút "Phê duyệt hoàn thành": lưu nguyên mọi chỉnh sửa đang
  // có trên form RỒI mới ép status/progress, để cấp quản lý vừa sửa vừa duyệt chỉ
  // bằng một lần bấm. Nhận React.SyntheticEvent vì hàm dùng cho cả onSubmit của
  // form lẫn onClick của nút.
  const handleUpdateTask = async (
    e: React.SyntheticEvent,
    overrides?: { status?: string; progress?: number }
  ) => {
    e.preventDefault();
    if (!editingTask) return;

    if (!editTitle.trim()) {
      alert("Vui lòng điền Tên công việc!");
      return;
    }
    if (!editAssignee) {
      alert("Vui lòng chọn Người nhận!");
      return;
    }

    // Chốt id trước: setEditingTask(null) bên dưới chạy trước hiệu ứng chúc mừng.
    const taskId = editingTask.id;
    const isApproving = overrides?.status === "completed";

    // Cùng một lớp chặn với thao tác kéo thẻ sang cột "Đã hoàn thành"
    // (handleDrop) — kết luận công việc xong là quyền của cấp quản lý.
    if (isApproving && !canManageTasks) {
      alert('Chỉ Trưởng phòng, Phó phòng, Tổ trưởng, Ban lãnh đạo hoặc Admin mới được phê duyệt hoàn thành công việc.');
      return;
    }

    // Ngày đã ấn định thì gửi lại đúng giá trị GỐC, không gửi giá trị trên form.
    // Ô đã `disabled` nên bình thường hai giá trị này trùng nhau — viết ra đây để
    // form không vô tình đẩy ngày khác lên và ăn lỗi từ trigger `trg_guard_task_dates`.
    const nextStartDate = lockStartDate ? editingTask.start_date : editStartDate;
    const nextDueDate = lockDueDate ? editingTask.due_date : editDueDate;

    try {
      const { error } = await supabase
        .from("tasks")
        .update({
          title: editTitle,
          assignee: editAssignee,
          priority: editPriority,
          due_date: nextDueDate || null,
          progress: Number(editProgress),
          status: editStatus,
          description: editDescription,
          start_date: nextStartDate || null,
          link: editLink,
          notes: editNotes,
          project_code: editProjectCode || null,
          // Bỏ chọn dự án -> xoá cả mã lẫn tên, không để tên mồ côi không mã.
          // Còn chọn mà tra không ra tên (dự án đã bị xoá khỏi danh mục) thì giữ
          // tên cũ trên task, đừng xoá trắng dữ liệu lịch sử.
          project_name: editProjectCode
            ? (projectNameOf(editProjectCode) || editingTask.project_name || null)
            : null,
          work_group: editWorkGroup || null,
          work_source: editWorkSource || null,
          attachment_files: editFiles,
          attachments: editFiles.length,
          ...overrides
        })
        .eq("id", editingTask.id);

      if (error) throw error;
      logTaskActivity("update");

      setIsEditModalOpen(false);
      setEditingTask(null);
      fetchTasks();

      if (isApproving) {
        // Hiệu ứng chúc mừng y hệt khi kéo thẻ vào cột "Đã hoàn thành"
        setJustCompletedId(taskId);
        setTimeout(() => setJustCompletedId(cur => (cur === taskId ? null : cur)), 1400);
      }
    } catch (err) {
      console.error("Error updating task:", err);
      alert("Lỗi khi cập nhật công việc!");
    }
  };

  const handleAiSuggestEdit = async () => {
    if (!editTitle) {
      alert("Vui lòng nhập Tên công việc trước khi tạo mô tả bằng AI!");
      return;
    }
    
    setIsAiSuggesting(true);
    try {
      const key = localStorage.getItem("openai_api_key");
      const headers: any = { "Content-Type": "application/json" };
      if (key) {
        headers["Authorization"] = `Bearer ${key}`;
      }
      
      const res = await apiFetch("/api/suggest-task-desc", {
        method: "POST",
        headers,
        body: JSON.stringify({ title: editTitle }),
      });
      
      const data = await res.json();
      if (data.error) {
        alert(data.error);
      } else if (data.description) {
        setEditDescription(data.description);
      }
    } catch (err) {
      console.error(err);
      alert("Lỗi kết nối khi gọi AI!");
    } finally {
      setIsAiSuggesting(false);
    }
  };

  // ─── GỐC PHÂN QUYỀN: "Danh sách nhân viên" (employees_directory) ───
  // Task chỉ lưu TÊN người nhận, nên phòng ban của task = phòng ban của người nhận
  // tra trong Danh sách nhân viên. Đổi phòng cho ai trong danh sách -> quyền tự theo.
  const findEmployeeByName = (name: string): EmployeeRef | null => {
    const key = normalizeName(name || "");
    if (!key) return null;
    return (
      employeesList.find(e => normalizeName(e.name) === key) ||
      employeesList.find(e => {
        const n = normalizeName(e.name);
        return !!n && (n.includes(key) || key.includes(n));
      }) ||
      null
    );
  };

  const myDeptKey = normalizeName(currentUser?.department || "");
  const amIDeptManager = isDeptManagerRole(currentUser?.role);

  // Ai được giao việc cho toàn công ty (không giới hạn phòng)
  const seesAllDepartments = !!currentUser && (
    currentUser.isAdmin ||
    currentUser.role.toLowerCase() === "admin" ||
    currentUser.isDirector ||
    isDirectorRole(currentUser.department) ||
    perms.canViewAllTasks
  );

  // Ô "Người nhận" liệt kê TOÀN CÔNG TY để các phòng phối hợp công việc.
  // Chỉ là danh sách chọn — quyền xem/sửa/duyệt việc vẫn theo luật cũ
  // (seesAllDepartments và RLS không đổi).
  const assignableEmployees = employeesList;

  // Lọc gợi ý cho ô "Người nhận": khớp cả TÊN lẫn PHÒNG BAN, cắt còn 30 dòng để
  // danh sách 112 người không làm dropdown ì. Giống hệt ô "Nhân viên tham dự".
  // Người ĐÃ chọn thì bỏ khỏi danh sách gợi ý — tránh chọn trùng rồi tạo hai
  // việc y hệt nhau cho cùng một người.
  const filteredAssignees = useMemo(() => {
    const q = assigneeSearch.trim().toLowerCase();
    return assignableEmployees
      .filter(e => !newAssignees.includes(e.name))
      .filter(e => !q || e.name.toLowerCase().includes(q) || (e.department || "").toLowerCase().includes(q))
      .slice(0, 30);
  }, [assignableEmployees, assigneeSearch, newAssignees]);

  /** Nhãn dự án của một việc — ưu tiên tên, không có thì lấy mã. */
  const taskProjectLabel = (t: Task) => (t.project_name || t.project_code || "").trim();

  // Danh sách dự án cho ô lọc: lấy từ CHÍNH các việc đang có, không lấy từ danh
  // mục. Danh mục `projects` để trống là chuyện bình thường, và việc cũ có thể
  // trỏ tới dự án đã bị gỡ khỏi danh mục — hai trường hợp đó mà lấy theo danh
  // mục thì ô lọc trống hoặc thiếu, người dùng tưởng hỏng.
  const projectOptions = useMemo(() => {
    const seen = new Set<string>();
    tasks.forEach(t => {
      const label = taskProjectLabel(t);
      if (label) seen.add(label);
    });
    return [...seen].sort((a, b) => a.localeCompare(b, "vi"));
  }, [tasks]);

  const filteredTasks = tasks.filter(t => {
    const matchesSearch = t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                          t.assignee.toLowerCase().includes(searchQuery.toLowerCase());
    if (!matchesSearch) return false;

    // ─── Lọc theo khoảng thời gian: VIỆC CÒN SỐNG TRONG KHOẢNG ĐANG XEM ───
    // Trước đây căn theo MỖI deadline: giao tháng 8 mà hạn tháng 10 thì mở tháng
    // 8 không thấy việc đâu — người giao tưởng mất, người nhận tưởng chưa bị giao.
    //
    // Nay dùng luật GIAO NHAU: việc hiện ở mọi tháng mà quãng [ngày giao → hạn]
    // có chạm vào khoảng đang xem. Ví dụ giao 14/08, hạn 10/10 -> thấy ở cả
    // tháng 8, 9 và 10. Thẻ chỉ "đi ngang qua" tháng này (hạn rơi tháng khác)
    // được gắn nhãn "Hạn ..." ở phần vẽ thẻ, nên không lẫn với việc tới hạn.
    //
    // Thiếu ngày thì nới ra chứ không siết lại — ẩn nhầm một việc tai hại hơn
    // nhiều so với hiện thừa một việc:
    //   chỉ có hạn        -> xét mỗi hạn (như luật cũ)
    //   chỉ có ngày giao  -> coi như còn chạy, hiện từ tháng giao trở đi
    //   không có ngày nào -> luôn hiện
    if (taskFrom && taskTo) {
      const start = dayKey(t.start_date);
      const due = dayKey(t.due_date);
      if (start && due) {
        if (start > taskTo || due < taskFrom) return false;
      } else if (due) {
        if (due < taskFrom || due > taskTo) return false;
      } else if (start) {
        if (start > taskTo) return false;
      }
    }

    // ─── Lọc theo Phòng ban / Ban điều hành ───
    // Bảng `tasks` chỉ lưu TÊN người nhận, không lưu phòng — nên phải tra ngược ra
    // phòng qua Danh sách nhân viên. Một số việc đặt thẳng tên phòng vào ô người
    // nhận (giao cho cả phòng), nên tra không ra người thì lấy chính ô đó làm phòng.
    if (filterDept !== "all" || filterBdh !== "all") {
      const wanted = normalizeName(filterDept !== "all" ? filterDept : filterBdh);
      const taskDept = normalizeName(findEmployeeByName(t.assignee)?.department || t.assignee);
      if (taskDept !== wanted) return false;
    }

    // ─── Lọc theo mức ưu tiên ───
    // Việc cũ chưa có ô ưu tiên được coi là "Trung bình", giống lúc nạp dữ liệu.
    if (filterPriority !== "all" && (t.priority || "Trung bình") !== filterPriority) return false;

    // ─── Lọc theo dự án ───
    if (filterProject !== "all") {
      const label = taskProjectLabel(t);
      if (filterProject === "__none__" ? !!label : label !== filterProject) return false;
    }

    if (!currentUser) return false;

    // Đơn NGHỈ PHÉP / CÔNG TÁC không thuộc bảng Kanban này — chúng hiển thị ở
    // trang Lịch công việc và được duyệt ở Lịch công việc / Duyệt yêu cầu.
    // Chúng nằm chung bảng `tasks` chỉ vì lý do lưu trữ, nên trước đây lọt vào
    // đây thành thẻ trùng lặp ở cột "Chờ phê duyệt" / "Cần chỉnh sửa", và kéo
    // thả còn đổi nhầm trạng thái duyệt của đơn.
    const titleLower = t.title.toLowerCase();
    const isLeaveRequest = titleLower.startsWith("nghỉ phép") || titleLower.includes("nghi phep");
    const isTripRequest = titleLower.startsWith("công tác") || titleLower.includes("cong tac");
    if (isLeaveRequest || isTripRequest) return false;

    const userEmail = currentUser.email.toLowerCase().trim();
    const userName = currentUser.name;

    // 1. THẤY TOÀN BỘ CÔNG TY: Admin, Giám đốc/Ban lãnh đạo, hoặc được cấp cờ riêng
    //    can_view_all_tasks (cờ đọc từ approval_permissions nên bàn giao tài khoản là
    //    quyền tự chuyển sang người tiếp nhận).
    //    LƯU Ý: Trưởng/Phó phòng & Tổ trưởng KHÔNG còn nằm ở đây — họ chỉ thấy phòng
    //    mình (xử lý ở bước 2), theo đúng quy định phân quyền theo phòng ban.
    const seesEverything =
      currentUser.isAdmin ||
      currentUser.role.toLowerCase() === "admin" ||
      currentUser.isDirector ||
      // người thuộc Ban Giám đốc (phòng ban, không phải chức danh) — giữ như trước
      isDirectorRole(currentUser.department) ||
      perms.canViewAllTasks;

    if (seesEverything) return true;

    // --- VPP TASK FILTER SYNC ---
    // If it is a VPP (Stationery) request task, apply custom visibility rules
    const isVppTask = t.title.toLowerCase().startsWith("vpp:") || t.title.toLowerCase().includes("vpp");
    if (isVppTask) {
      // 1. HR Department staff who handle VPP see all VPP tasks
      const userDept = currentUser.department ? currentUser.department.toLowerCase().trim() : "";
      // Nhận diện phòng HCNS qua helper trung tâm (thay so chuỗi rời rạc).
      const isUserInHr = isHrDept(currentUser.department) || perms.canManageVpp;
      if (isUserInHr) return true;

      // 2. The requester sees their own requested VPP tasks
      let requesterName = "";
      try {
        const notesObj = JSON.parse(t.notes || "{}");
        requesterName = notesObj.requesterName || "";
      } catch (e) {}

      const isRequester = requesterName && (
        requesterName.toLowerCase().includes(userName.toLowerCase()) ||
        userName.toLowerCase().includes(requesterName.toLowerCase())
      );
      if (isRequester) return true;

      // 3. Employees in the target department see tasks of their department
      const targetAssignee = t.assignee.toLowerCase().trim();
      if (
        userDept && (
          targetAssignee === userDept ||
          targetAssignee.includes(userDept) ||
          userDept.includes(targetAssignee)
        )
      ) {
        return true;
      }

      // Hide if none of the criteria are met
      return false;
    }

    // 2. QUẢN LÝ CẤP PHÒNG (Trưởng phòng / Phó phòng / Tổ trưởng theo chức danh trong
    //    Danh sách nhân viên): thấy mọi task của nhân viên CÙNG PHÒNG với mình.
    //    Phòng của task = phòng của người nhận, tra trong Danh sách nhân viên.
    if (amIDeptManager && myDeptKey) {
      const taskDeptKey = normalizeName(findEmployeeByName(t.assignee)?.department || "");
      if (taskDeptKey && taskDeptKey === myDeptKey) return true;
      // không khớp phòng -> rơi xuống các luật dưới (giám sát / task của chính mình)
    }

    // 3. Quan hệ giám sát (approval_permissions.supervises_name): người này thấy task
    // của người họ giám sát + của chính mình. Trước đây so cứng "Như Quỳnh thấy Thanh
    // Hằng" / "Hoành Anh thấy Thùy Quyên" — giờ là dữ liệu, tự chuyển giao khi đổi người.
    if (perms.supervisesName) {
      const supervisedLower = perms.supervisesName.toLowerCase();
      const targetAssignee = t.assignee.toLowerCase();
      const cleanUserName = userName.toLowerCase();
      return targetAssignee.includes(supervisedLower) || supervisedLower.includes(targetAssignee) ||
             targetAssignee === userEmail ||
             targetAssignee.includes(cleanUserName) || cleanUserName.includes(targetAssignee);
    }

    // 4. Các nhân viên, chuyên viên khác thì tự thấy task của chính họ
    const targetAssignee = t.assignee.toLowerCase();
    const cleanUserName = userName.toLowerCase();
    return targetAssignee === cleanUserName || 
           targetAssignee.includes(cleanUserName) ||
           cleanUserName.includes(targetAssignee) ||
           targetAssignee === userEmail;
  });

  // Chỉ huy trưởng / Chỉ huy phó của Ban điều hành dự án có quyền y hệt
  // Trưởng phòng / Phó phòng khối Văn phòng — xem isDeptManagerRole ở đầu file.
  //
  // Giám đốc / Phó Giám đốc (currentUser.isDirector = isDirectorRole(role)) trước
  // đây BỊ QUÊN ở đây: danh sách chỉ có cấp phòng nên Giám đốc không xoá được việc
  // và không kết luận được "Đã hoàn thành" — dù hàm SQL caller_can_manage_tasks()
  // của migration 010 vẫn cho phép. Giao diện chặt hơn CSDL, nay bổ sung cho khớp.
  const canManageTasks = !!(currentUser && (
    currentUser.isAdmin ||
    currentUser.role.toLowerCase() === "admin" ||
    currentUser.isDirector ||
    currentUser.role.toLowerCase().includes("trưởng phòng") ||
    currentUser.role.toLowerCase().includes("truong phong") ||
    currentUser.role.toLowerCase().includes("phó phòng") ||
    currentUser.role.toLowerCase().includes("pho phong") ||
    currentUser.role.toLowerCase().includes("phó trưởng phòng") ||
    currentUser.role.toLowerCase().includes("pho truong phong") ||
    currentUser.role.toLowerCase().includes("chỉ huy trưởng") ||
    currentUser.role.toLowerCase().includes("chi huy truong") ||
    currentUser.role.toLowerCase().includes("chỉ huy phó") ||
    currentUser.role.toLowerCase().includes("chi huy pho") ||
    currentUser.role.toLowerCase().includes("tổ trưởng") ||
    currentUser.role.toLowerCase().includes("to truong") ||
    currentUser.role.toLowerCase().includes("leader")
  ));

  // KHOÁ NGÀY BẮT ĐẦU / DEADLINE ĐÃ ẤN ĐỊNH
  // Nhân viên không được tự dời hạn công việc của mình. Nhưng ô còn TRỐNG thì vẫn
  // đặt được lần đầu (task chưa có hạn vẫn dùng bình thường) — đặt xong là khoá.
  // Điều kiện xét trên giá trị GỐC của task (editingTask), không phải giá trị đang
  // gõ trên form: xét theo form thì vừa gõ xong ô đã tự khoá giữa chừng.
  // Chỉ khoá ở modal SỬA. Lúc TẠO MỚI ai cũng đặt hạn thoải mái.
  // Tầng chặn thật nằm ở trigger `trg_guard_task_dates` (migration 046) — ở đây
  // chỉ là hiển thị, gọi thẳng API thì giao diện không cản được.
  const lockStartDate = !canManageTasks && !!editingTask?.start_date;
  const lockDueDate = !canManageTasks && !!editingTask?.due_date;
  // Task tổng: tiến độ = Σ trọng số × tiến độ đầu mục (chỉ hiển thị, không ghi DB)
  const shownProgress = (t: Task) =>
    t.is_group ? groupProgress(tasks.filter(c => c.parent_id === t.id)) : t.progress;
  const isGroupEdit = !!editingTask?.is_group;
  const pv = editingTask && isGroupEdit ? shownProgress(editingTask) : editProgress;

  // ─── Tải công việc hoàn thành ra Excel ───
  // Lấy ĐÚNG những thẻ đang hiện ở cột "Đã hoàn thành" — tức là đã qua đủ bộ lọc
  // (tìm kiếm, thời gian, ưu tiên, dự án, phòng ban/BĐH) VÀ phạm vi quyền xem
  // của tài khoản. Không truy vấn lại DB: file luôn khớp với cái người dùng thấy.
  const completedTasks = filteredTasks.filter(t => t.status === "completed");
  const handleExportCompleted = async () => {
    if (exportingDone || completedTasks.length === 0) return;
    setExportingDone(true);
    try {
      const XLSX = await import("xlsx");
      const period =
        taskFrom === monthFirstDay(taskMonth) && taskTo === monthLastDay(taskMonth)
          ? `Tháng ${parseInt(taskMonth.slice(5), 10)}/${taskMonth.slice(0, 4)}`
          : `${fmtD(taskFrom)} – ${fmtD(taskTo)}`;

      const header = [
        "STT", "Tên công việc", "Người thực hiện", "Phòng ban", "Mã dự án", "Tên dự án",
        "Nhóm công việc", "Nguồn công việc", "Mức ưu tiên", "Ngày bắt đầu", "Deadline",
        "Tiến độ (%)", "Mô tả", "Link", "Tệp đính kèm",
      ];
      // Sắp theo người thực hiện rồi tới deadline — đọc file theo từng người.
      const rows = [...completedTasks].sort((a, b) =>
        a.assignee.localeCompare(b.assignee, "vi") || dayKey(a.due_date).localeCompare(dayKey(b.due_date))
      );
      const body = rows.map((t, i) => [
        i + 1,
        t.title,
        t.assignee,
        findEmployeeByName(t.assignee)?.department || "",
        t.project_code || "",
        t.project_name || "",
        t.work_group || "",
        t.work_source || "",
        t.priority || "Trung bình",
        fmtD(dayKey(t.start_date)),
        fmtD(dayKey(t.due_date)),
        Number(t.progress) || 0,
        t.description || "",
        t.link || "",
        t.attachment_files.map(f => f.name).join("; "),
      ]);

      const sheet = XLSX.utils.aoa_to_sheet([
        ["DANH SÁCH CÔNG VIỆC ĐÃ HOÀN THÀNH"],
        [`Kỳ: ${period}`, "", `Số công việc: ${rows.length}`, "",
         `Xuất lúc: ${new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}`],
        [],
        header,
        ...body,
      ]);
      sheet["!cols"] = [
        { wch: 5 }, { wch: 42 }, { wch: 24 }, { wch: 24 }, { wch: 12 }, { wch: 28 },
        { wch: 18 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
        { wch: 10 }, { wch: 48 }, { wch: 30 }, { wch: 30 },
      ];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, sheet, "Đã hoàn thành");
      XLSX.writeFile(wb, `cong-viec-hoan-thanh_${taskFrom || "dau"}_${taskTo || "cuoi"}.xlsx`);
    } catch (err) {
      console.error("Export completed tasks error:", err);
      alert("Không xuất được Excel: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setExportingDone(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-[#F7F9FC]">
      <Sidebar />
      <div className="ml-60 flex-1 flex flex-col min-w-0">
        {/* Phụ đề nói đúng phạm vi người xem đang thấy (trước đây cứng là "phòng
            Hành chính Nhân sự" với mọi người). */}
        <Header
          title="Quản lý Công việc"
          subtitle={
            !currentUser
              ? "Bảng theo dõi và quản lý công việc"
              : (currentUser.isAdmin || currentUser.isDirector || perms.canViewAllTasks)
                ? "Bảng theo dõi công việc — toàn công ty"
                : amIDeptManager && currentUser.department
                  ? `Bảng theo dõi công việc — ${currentUser.department}`
                  : "Bảng theo dõi công việc của bạn"
          }
        />

        <main className="flex-1 p-8 space-y-6 overflow-y-auto">
          {/* Subheader Filters */}
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2 w-full lg:grid lg:grid-cols-5 lg:gap-3">
              {/* Search */}
              <div className="relative col-span-2 lg:col-span-1 lg:min-w-0">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm kiếm nhiệm vụ, người làm..."
                  className="w-full pl-9 pr-4 py-2 text-xs bg-white border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500/40 transition-all shadow-sm"
                />
              </div>
              {/* Lọc theo mức ưu tiên — hiện với MỌI tài khoản, kể cả người chỉ
                  thấy việc của riêng mình. Đổi viền/chữ theo mức đang chọn để
                  nhìn lướt là biết bảng đang lọc gì. */}
              <div
                className={`col-span-2 lg:col-span-1 lg:min-w-0 flex items-center gap-2 bg-white px-3 py-2 border rounded-xl shadow-sm transition-colors ${
                  filterPriority === "Cao" ? "border-rose-300" :
                  filterPriority === "Trung bình" ? "border-amber-300" :
                  filterPriority === "Thấp" ? "border-emerald-300" :
                  "border-slate-200"
                }`}
              >
                <Filter
                  size={13}
                  className={
                    filterPriority === "Cao" ? "text-rose-500" :
                    filterPriority === "Trung bình" ? "text-amber-500" :
                    filterPriority === "Thấp" ? "text-emerald-500" :
                    "text-slate-400"
                  }
                />
                <select
                  value={filterPriority}
                  onChange={(e) => setFilterPriority(e.target.value)}
                  className={`text-xs bg-transparent outline-none font-semibold cursor-pointer min-w-0 flex-1 truncate ${
                    filterPriority === "all" ? "text-slate-600" : "text-slate-800"
                  }`}
                >
                  <option value="all">Tất cả loại công việc</option>
                  <option value="Cao">Cao</option>
                  <option value="Trung bình">Trung bình</option>
                  <option value="Thấp">Thấp</option>
                </select>
              </div>

              {/* Lọc theo dự án — cũng hiện với MỌI tài khoản. Danh sách dựng từ
                  chính các việc đang có nên không phụ thuộc danh mục dự án. */}
              <div
                className={`col-span-2 lg:col-span-1 lg:min-w-0 flex items-center gap-2 bg-white px-3 py-2 border rounded-xl shadow-sm transition-colors ${
                  filterProject === "all" ? "border-slate-200" : "border-blue-300"
                }`}
              >
                <Building2 size={13} className={filterProject === "all" ? "text-slate-400" : "text-blue-500"} />
                <select
                  value={filterProject}
                  onChange={(e) => setFilterProject(e.target.value)}
                  className={`text-xs bg-transparent outline-none font-semibold cursor-pointer min-w-0 flex-1 truncate max-w-none ${
                    filterProject === "all" ? "text-slate-600" : "text-slate-800"
                  }`}
                >
                  <option value="all">Tất cả dự án</option>
                  <option value="__none__">— Không thuộc dự án nào —</option>
                  {projectOptions.map(p => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>

              {/* Lọc Phòng ban / Ban điều hành — CHỈ hiện với người xem được toàn công
                  ty. Người khác vốn chỉ thấy việc phòng mình, bày ra chỉ tổ rối. */}
              {seesAllDepartments && (
                <>
                  <div className="flex items-center gap-2 bg-white px-3 py-2 border border-slate-200 rounded-xl shadow-sm lg:min-w-0">
                    <Filter size={13} className="text-slate-400" />
                    <select
                      value={filterDept}
                      onChange={(e) => {
                        setFilterDept(e.target.value);
                        if (e.target.value !== "all") setFilterBdh("all");
                      }}
                      className="text-xs text-slate-600 bg-transparent outline-none font-semibold cursor-pointer min-w-0 flex-1 truncate"
                    >
                      <option value="all">Tất cả phòng ban</option>
                      {DEPARTMENTS.map(d => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-2 bg-white px-3 py-2 border border-slate-200 rounded-xl shadow-sm lg:min-w-0">
                    <Filter size={13} className="text-slate-400" />
                    <select
                      value={filterBdh}
                      onChange={(e) => {
                        setFilterBdh(e.target.value);
                        if (e.target.value !== "all") setFilterDept("all");
                      }}
                      className="text-xs text-slate-600 bg-transparent outline-none font-semibold cursor-pointer min-w-0 flex-1 truncate"
                    >
                      <option value="all">Tất cả Ban điều hành</option>
                      {BDH_OPTIONS.map(bdh => (
                        <option key={bdh} value={bdh}>{bdh}</option>
                      ))}
                    </select>
                  </div>
                </>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 lg:grid lg:grid-cols-5 lg:gap-3">
            {/* Bộ lọc thời gian dạng nút gọn — bấm mới bung lịch chọn */}
            <div className="relative col-span-2 lg:col-span-1">
              <button
                onClick={() => setShowDateFilter(v => !v)}
                className="flex items-center justify-between gap-2 w-full bg-white border border-slate-200 hover:border-blue-300 hover:bg-blue-50/40 px-3 py-2 rounded-xl shadow-sm text-xs font-bold text-slate-700 transition-colors cursor-pointer"
              >
                <span>📅</span>
                <span>
                  {taskFrom === monthFirstDay(taskMonth) && taskTo === monthLastDay(taskMonth)
                    ? `Tháng ${parseInt(taskMonth.slice(5), 10)}/${taskMonth.slice(0, 4)}`
                    : `${fmtD(taskFrom)} – ${fmtD(taskTo)}`}
                </span>
                <ChevronRight size={12} className={`transition-transform ${showDateFilter ? "rotate-90" : ""}`} />
              </button>

              {showDateFilter && (
                <>
                  {/* Lớp phủ trong suốt: bấm ra ngoài để đóng */}
                  <div className="fixed inset-0 z-20" onClick={() => setShowDateFilter(false)} />
                  <div className="absolute left-0 top-full mt-2 z-30 bg-white border border-slate-200 rounded-2xl shadow-xl p-4 w-64 space-y-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Chọn nhanh theo tháng</label>
                      <input
                        type="month"
                        value={taskMonth}
                        onChange={(e) => handleTaskMonthChange(e.target.value)}
                        className="w-full text-xs font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 outline-none focus:border-blue-300 cursor-pointer"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Từ ngày</label>
                        <input
                          type="date"
                          value={taskFrom}
                          onChange={(e) => { setTaskFrom(e.target.value); if (e.target.value) setTaskMonth(e.target.value.slice(0, 7)); }}
                          className="w-full text-xs font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-2 outline-none focus:border-blue-300 cursor-pointer"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Đến ngày</label>
                        <input
                          type="date"
                          value={taskTo}
                          onChange={(e) => setTaskTo(e.target.value)}
                          className="w-full text-xs font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-2 outline-none focus:border-blue-300 cursor-pointer"
                        />
                      </div>
                    </div>
                    <button
                      onClick={() => setShowDateFilter(false)}
                      className="w-full text-xs font-black text-white bg-[#005BAC] hover:bg-blue-700 rounded-lg py-2 transition-colors cursor-pointer"
                    >
                      Xong
                    </button>
                  </div>
                </>
              )}
            </div>

            <div className="contents">
            <button
              onClick={handleExportCompleted}
              disabled={loading || exportingDone || completedTasks.length === 0}
              title={
                completedTasks.length === 0
                  ? "Không có công việc hoàn thành nào trong danh sách đang lọc"
                  : `Tải ${completedTasks.length} công việc đã hoàn thành (theo bộ lọc hiện tại)`
              }
              className="col-span-2 lg:col-span-1 flex items-center justify-center gap-1.5 w-full bg-white border border-emerald-200 hover:bg-emerald-50 text-emerald-700 text-xs font-bold px-4 py-2 rounded-xl transition-all active:scale-95 shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
            >
              {exportingDone ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              Tải công việc hoàn thành
            </button>

            {currentUser?.isAdmin && (
              <button
                onClick={() => setShowBulkDelete(true)}
                disabled={loading || deletingTask || filteredTasks.length === 0}
                title={`Chỉ Admin: xoá vĩnh viễn ${filteredTasks.length} công việc đang hiện (theo bộ lọc hiện tại)`}
                className="flex items-center justify-center gap-1.5 w-full bg-white border border-rose-500 text-rose-600 hover:bg-rose-50 text-xs font-bold px-4 py-2 rounded-xl transition-all active:scale-95 shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
              >
                <Trash2 size={14} /> Xóa task
              </button>
            )}

            <button
              onClick={() => {
                if (currentUser) {
                  setNewAssignees([currentUser.name]);
                }
                setNewStatus("planning");
                setIsModalOpen(true);
              }}
              className={`flex items-center justify-center gap-1.5 w-full bg-[#005BAC] hover:bg-blue-700 text-white text-xs font-bold px-4 py-2 rounded-xl transition-all active:scale-95 shadow-md shadow-blue-600/10 cursor-pointer ${currentUser?.isAdmin ? "" : "col-span-2 lg:col-auto"}`}
            >
              <Plus size={14} /> Thêm công việc
            </button>
            {/* Sang trang KPI Công việc (app/tasks/kpi). Phạm vi xem bên đó khớp bảng này. */}
            <Link
              href="/tasks/kpi"
              className="col-span-2 lg:col-span-1 flex items-center justify-center gap-1.5 w-full px-4 py-2 text-xs font-bold text-indigo-600 bg-indigo-500/10 border border-indigo-500/40 rounded-xl hover:bg-indigo-500/20 transition-all active:scale-95"
            >
              <Target size={14} /> Xem KPI công việc
            </Link>
            </div>
            </div>
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center h-[400px] text-slate-400 gap-2">
              <Loader2 className="animate-spin text-blue-600" size={28} />
              <p className="text-xs font-semibold">Đang tải công việc từ Supabase...</p>
            </div>
          ) : (
            /* Kanban Board Container —
               Từ md trở lên dùng auto-fit thay cho mốc cố định grid-cols-2/3/6:
               mốc cố định tính theo bề rộng CỬA SỔ, nhưng sidebar đã ăn 240px nên
               ở ~1280px 6 cột chỉ còn ~150px/cột, nhỏ hơn min-w-[220px] của cột ->
               cột tràn đè lên cột bên cạnh. auto-fit tự xếp số cột vừa đúng chỗ
               trống (mỗi cột tối thiểu 220px), thiếu chỗ thì xuống hàng. */
            <div className="flex overflow-x-auto pb-4 gap-4 items-start md:grid md:grid-cols-[repeat(auto-fit,minmax(220px,1fr))] md:overflow-x-visible">
              {COLUMNS.map((col) => {
                const colTasks = filteredTasks.filter(t => t.status === col.id);

                // Group tasks by assignee when the column benefits from it (planning/completed).
                // Groups of size 1 render as a normal card; only groups with 2+ tasks collapse.
                const groups: { key: string; assignee: string; tasks: Task[] }[] = [];
                if (GROUPED_COLUMNS.has(col.id)) {
                  const order: string[] = [];
                  const map = new Map<string, Task[]>();
                  colTasks.forEach(t => {
                    if (!map.has(t.assignee)) {
                      map.set(t.assignee, []);
                      order.push(t.assignee);
                    }
                    map.get(t.assignee)!.push(t);
                  });
                  order.forEach(assignee => {
                    groups.push({ key: `${col.id}:${assignee}`, assignee, tasks: map.get(assignee)! });
                  });
                }

                return (
                  <div 
                    key={col.id} 
                    onDragOver={(e) => {
                      e.preventDefault();
                      // Người không đủ quyền kéo qua cột "Đã hoàn thành" -> con trỏ
                      // hiện dấu cấm ngay, không đợi thả xong mới báo.
                      if (col.id === "completed" && !canManageTasks) {
                        e.dataTransfer.dropEffect = "none";
                      }
                    }}
                    onDrop={(e) => handleDrop(e, col.id)}
                    className={`flex flex-col gap-4 min-w-[220px] w-[75vw] max-w-[320px] md:w-auto md:max-w-none shrink-0 bg-slate-100/50 p-3 rounded-2xl border border-slate-200/50 min-h-[500px] ${
                      col.id === "completed" && !canManageTasks && draggedTaskId ? "opacity-60" : ""
                    }`}
                  >
                    {/* Column Header */}
                    <div className={`flex items-center justify-between border-t-2 ${col.color} pt-2`}>
                      <div className="flex items-center gap-2">
                        <span className="font-heading font-bold text-xs text-slate-700">{col.title}</span>
                        <span className="text-[10px] font-extrabold text-slate-400 bg-slate-200/80 px-2 py-0.5 rounded-full">{colTasks.length}</span>
                      </div>
                      <button
                        onClick={() => {
                          if (currentUser) {
                            setNewAssignees([currentUser.name]);
                          }
                          setNewStatus(col.id);
                          setIsModalOpen(true);
                        }}
                        className="text-slate-400 hover:text-slate-600"
                        title={`Thêm công việc vào cột ${col.title}`}
                      >
                        <Plus size={13} />
                      </button>
                    </div>

                    {/* Task Cards */}
                    <div className="space-y-3 flex-1">
                      {(() => {
                        const renderCard = (task: Task) => {
                          const cardStyle = getCardStyles(task.status);
                          // Đến hạn ĐÚNG HÔM NAY -> viền + nền đỏ cảnh báo. Việc đã xong
                          // thì thôi, không còn gì để nhắc.
                          const isDueToday = dayKey(task.due_date) === todayKey && task.status !== "completed";
                          // Trước hạn ĐÚNG 1 NGÀY -> cảnh báo vàng. Luôn xét sau
                          // isDueToday để hạn hôm nay giữ màu đỏ, không bị vàng đè.
                          const isDueTomorrow = dayKey(task.due_date) === tomorrowKey && task.status !== "completed";
                          // Phải THAY nền theo trạng thái chứ không chồng thêm class: nền
                          // gốc là gradient (background-image) nên sẽ phủ lên màu đỏ
                          // (background-color) và cảnh báo coi như mất.
                          const cardBg = isDueToday
                            ? "bg-rose-500/20 border-rose-300/70 border-l-4 border-l-rose-600"
                            : isDueTomorrow
                              ? "bg-amber-500/20 border-amber-300/70 border-l-4 border-l-amber-600"
                              : cardStyle.bg;
                          // Việc chỉ ĐI NGANG QUA khoảng đang xem: đã giao rồi nhưng hạn
                          // rơi vào tháng khác. Luật lọc "giao nhau" cố ý cho nó hiện để
                          // không tàng hình, nhưng phải nói rõ hạn nằm ở đâu — nếu không
                          // người xem tưởng việc này phải xong trong tháng.
                          const dueOutsideRange =
                            !!taskFrom && !!taskTo && !!dayKey(task.due_date) &&
                            (dayKey(task.due_date) < taskFrom || dayKey(task.due_date) > taskTo);
                          return (
                            <div
                              key={task.id}
                              draggable
                              onDragStart={(e) => handleDragStart(e, task.id)}
                              onClick={(e) => {
                                if ((e.target as HTMLElement).closest('button')) {
                                  return;
                                }
                                handleOpenEditModal(task);
                              }}
                              className={`rounded-xl p-4 transition-all duration-300 hover:scale-[1.015] hover:-translate-y-0.5 border flex flex-col justify-between h-40 cursor-pointer active:cursor-grabbing relative group ${cardBg} ${cardStyle.shadow} ${
                                justCompletedId === task.id
                                  ? "scale-[1.04] ring-2 ring-emerald-400/80 shadow-xl shadow-emerald-500/25"
                                  : isDueToday
                                    ? "ring-2 ring-rose-500 shadow-lg shadow-rose-500/25"
                                    : isDueTomorrow
                                      ? "ring-2 ring-amber-500 shadow-lg shadow-amber-500/25"
                                      : ""
                              }`}
                            >
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                  <span className={`text-[8px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                                    task.priority === "Cao" ? "bg-rose-600 text-white shadow-sm shadow-rose-500/20" :
                                    task.priority === "Trung bình" ? "bg-amber-500 text-white shadow-sm shadow-amber-500/20" :
                                    "bg-blue-500 text-white shadow-sm shadow-blue-500/20"
                                  }`}>
                                    {task.priority}
                                  </span>
                                  {/* Chỉ cấp quản lý mới thấy dấu X xoá. Trước đây còn nối
                                      thêm vế "là người phụ trách task này" nên nhân viên
                                      thường rê chuột vào thẻ của mình là xoá được, dù nút
                                      "Xóa Task" trong modal (gate bằng canManageTasks) đã ẩn
                                      — hai chỗ lệch nhau. Nay dùng chung một điều kiện. */}
                                  {canManageTasks && (
                                    <button
                                      onClick={() => handleDeleteTask(task.id)}
                                      className="text-slate-400 hover:text-rose-600 opacity-0 group-hover:opacity-100 transition-opacity bg-white/60 p-0.5 rounded-full shadow-sm hover:scale-105 active:scale-95 transition-all"
                                    >
                                      <X size={12} />
                                    </button>
                                  )}
                                </div>
                                <p className={`font-heading font-bold text-xs leading-snug line-clamp-2 ${cardStyle.title}`}>{task.title}</p>
                                {(task.is_group || task.parent_id || task.kpi_hold) && (
                                  <p className="mt-1 text-[9px] font-bold text-slate-500">
                                    {task.is_group && (() => {
                                      const kids = tasks.filter(c => c.parent_id === task.id);
                                      return `Task tổng · ${kids.length} đầu mục · ${groupProgress(kids)}%`;
                                    })()}
                                    {task.parent_id && `↳ Đầu mục · ${task.kpi_weight ?? 0}%`}
                                    {task.kpi_hold && " · Tạm hoãn KPI"}
                                  </p>
                                )}
                              </div>

                              <div className="space-y-2 pt-2 border-t border-slate-200/40">
                                {/* Assignee & Progress */}
                                <div className="flex items-center justify-between text-[9px]">
                                  <span className="flex items-center gap-1 font-extrabold text-slate-700">
                                    <User size={10} className="opacity-70" /> {task.assignee}
                                  </span>
                                  <span className={`font-extrabold transition-colors duration-500 ${
                                    shownProgress(task) >= 100 ? "text-emerald-600" : "text-slate-800"
                                  }`}>
                                    {shownProgress(task)}%
                                  </span>
                                </div>

                                {/* Thanh tiến độ — chạy mượt tới mốc mới, xanh lá khi đủ 100% */}
                                <div className="h-1.5 w-full bg-slate-200/70 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-[width,background-color] duration-700 ease-out ${
                                      shownProgress(task) >= 100
                                        ? "bg-gradient-to-r from-emerald-400 to-emerald-500"
                                        : "bg-gradient-to-r from-blue-400 to-blue-500"
                                    }`}
                                    style={{ width: `${Math.min(100, Math.max(0, shownProgress(task) || 0))}%` }}
                                  />
                                </div>

                                {/* Footer Info */}
                                <div className="flex items-center justify-between gap-2 text-[9px] text-slate-500 font-bold">
                                  <span
                                    title={dueOutsideRange ? "Việc đang chạy — hạn rơi vào tháng khác, không phải tháng đang xem" : undefined}
                                    className={`flex items-center gap-0.5 shrink-0 ${isDueToday ? "text-rose-600 font-extrabold" : isDueTomorrow ? "text-amber-600 font-extrabold" : dueOutsideRange ? "text-slate-400" : ""}`}
                                  >
                                    <Calendar size={10} className="opacity-75" />
                                    {task.due_date
                                      ? `${dueOutsideRange ? "Hạn " : ""}${new Date(task.due_date).toLocaleDateString("vi-VN", { day: '2-digit', month: '2-digit' })}`
                                      : "Không hạn"}
                                    {isDueToday && <span className="ml-1 bg-rose-600 text-white px-1.5 py-0.5 rounded-full text-[8px] uppercase tracking-wide">Hôm nay</span>}
                                    {isDueTomorrow && <span className="ml-1 bg-amber-600 text-white px-1.5 py-0.5 rounded-full text-[8px] uppercase tracking-wide">Ngày mai</span>}
                                    {dueOutsideRange && <span className="ml-1 bg-slate-400 text-white px-1.5 py-0.5 rounded-full text-[8px] uppercase tracking-wide">Tháng khác</span>}
                                  </span>
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    {/* Tên dự án — chỉ hiện khi task có chọn dự án. Thẻ cao cố
                                        định h-40 nên BẮT BUỘC truncate: tên dài như "Dự án ĐMT
                                        Trà Vinh 2" mà xuống dòng là vỡ cả thẻ. Tên đầy đủ kèm
                                        mã dự án nằm ở tooltip khi rê chuột. */}
                                    {(task.project_name || task.project_code) && (
                                      <span
                                        title={[task.project_code, task.project_name].filter(Boolean).join(" — ")}
                                        className="flex items-center gap-0.5 min-w-0 text-blue-600"
                                      >
                                        <Building2 size={10} className="opacity-75 shrink-0" />
                                        <span className="truncate font-extrabold">{task.project_name || task.project_code}</span>
                                      </span>
                                    )}
                                    {task.attachments > 0 && <span className="flex items-center gap-0.5 shrink-0"><Paperclip size={10} /> {task.attachments}</span>}
                                    {(commentCounts[task.id] ?? task.comments) > 0 && <span className="flex items-center gap-0.5 shrink-0"><MessageSquare size={10} /> {commentCounts[task.id] ?? task.comments}</span>}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        };

                        if (GROUPED_COLUMNS.has(col.id)) {
                          return groups.map((group) => {
                            if (group.tasks.length === 1) {
                              return renderCard(group.tasks[0]);
                            }
                            const isExpanded = expandedGroups.has(group.key);
                            return (
                              <div key={group.key} className="space-y-2">
                                <button
                                  type="button"
                                  onClick={() => toggleGroup(group.key)}
                                  className="w-full flex items-center justify-between gap-2 bg-white/70 hover:bg-white border border-slate-200/60 rounded-xl px-3 py-2 shadow-sm transition-colors cursor-pointer"
                                >
                                  <span className="flex items-center gap-1.5 text-[10px] font-extrabold text-slate-700 truncate">
                                    <Users size={11} className="opacity-70 shrink-0" />
                                    <span className="truncate">{group.assignee}</span>
                                    {/* Phòng ban của người nhận — tra từ Danh sách nhân viên */}
                                    {findEmployeeByName(group.assignee)?.department && (
                                      <span className="shrink-0 text-[9px] font-bold text-slate-400 normal-case">
                                        · {findEmployeeByName(group.assignee)!.department}
                                      </span>
                                    )}
                                  </span>
                                  <span className="flex items-center gap-1 shrink-0">
                                    <span className="text-[9px] font-extrabold text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-full">{group.tasks.length}</span>
                                    {isExpanded ? <ChevronDown size={12} className="text-slate-400" /> : <ChevronRight size={12} className="text-slate-400" />}
                                  </span>
                                </button>
                                {isExpanded && (
                                  <div className="space-y-3 pl-1">
                                    {group.tasks.map(renderCard)}
                                  </div>
                                )}
                              </div>
                            );
                          });
                        }

                        return colTasks.map(renderCard);
                      })()}
                      {colTasks.length === 0 && (
                        <div className="h-32 border-2 border-dashed border-slate-200/50 rounded-xl flex items-center justify-center text-slate-300 text-xs italic">
                          Kéo thả vào đây
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* ─── DANH SÁCH VIỆC THEO DÕI ───
              Nằm dưới Kanban, TỰ ẨN khi cột "Update thông tin" chưa có việc nào
              (panel tự return null). Dùng `filteredTasks` chứ không phải `tasks`
              để bảng này ăn theo đúng bộ lọc phòng ban / BĐH / tháng đang chọn
              phía trên — nhìn xuống dưới không bị lệch ngữ cảnh với board. */}
          {!loading && (
            <TaskTrackingPanel
              tasks={filteredTasks.filter(t => t.status === "tracking")}
              employees={assignableEmployees}
              canManage={canManageTasks}
              currentUserName={currentUser?.name || ""}
              readSmtpConfig={readSmtpConfig}
              onChanged={fetchTasks}
            />
          )}
        </main>
      </div>

      {/* Add Task Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          {/* max-w-5xl: form đã lên 14 trường, khung hẹp thì mỗi hàng 2 cột bị bóp
              lại, ô "Người nhận" chọn 3-4 người là thẻ tên tràn xuống mấy dòng.
              Vẫn để w-full + p-4 ở lớp ngoài nên màn hình nhỏ tự co lại vừa khít.
              max-h + overflow-y-auto là phần QUAN TRỌNG cho màn hình nhỏ: trước
              đây modal không giới hạn chiều cao, laptop 13" hoặc cửa sổ thấp là
              nút "Tạo Task" nằm ngoài màn hình và KHÔNG cuộn tới được. */}
          <div className="bg-white rounded-2xl w-full max-w-5xl max-h-[90vh] overflow-y-auto p-6 shadow-2xl border border-slate-100 space-y-4 animate-in fade-in-50 zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-heading font-extrabold text-sm text-slate-800">Tạo công việc mới</h3>
              {/* Đang tạo mà bấm X thì closeCreateModal xoá luôn tệp vừa tải lên
                  trong khi task đang được ghi -> việc mất tệp đính kèm. */}
              <button
                onClick={closeCreateModal}
                disabled={creatingTask}
                className="text-slate-400 hover:text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleCreateTask} className="space-y-4 text-xs font-semibold text-slate-700">
              {/* Task Title */}
              <div className="space-y-1">
                <label className="text-slate-500">Tên công việc <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="Nhập tên công việc..."
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500/40 text-slate-800 font-medium placeholder:text-slate-400"
                />
              </div>

              {/* Description & AI suggest */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-slate-500">Mô tả</label>
                  <button
                    type="button"
                    onClick={handleAiSuggest}
                    disabled={isAiSuggesting}
                    className="flex items-center gap-1.5 px-3 py-1 bg-indigo-50 hover:bg-indigo-100 disabled:bg-slate-50 text-[10px] text-indigo-600 disabled:text-slate-400 rounded-lg font-bold transition-all border border-indigo-150/50 cursor-pointer active:scale-95"
                  >
                    {isAiSuggesting ? "Đang tạo gợi ý..." : "✨ Gợi ý bằng AI"}
                  </button>
                </div>
                <textarea
                  placeholder="Mô tả chi tiết công việc..."
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  rows={3}
                  className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500/40 text-slate-800 font-medium placeholder:text-slate-400 resize-none"
                />
              </div>

              {/* Assignee & Status */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  {/* Nói rõ đang lấy nhân sự của phòng nào và bao nhiêu người — để
                      người dùng kiểm chứng được bộ lọc, không phải đoán. */}
                  <label className="text-slate-500">
                    Người nhận <span className="text-rose-500">*</span>
                    <span className="ml-1 text-[11px] font-semibold text-slate-400">
                      {`(toàn công ty — ${assignableEmployees.length} người)`}
                    </span>
                  </label>
                  {/* Picker có ô tìm kiếm — dựng theo đúng ô "Nhân viên tham dự" ở
                      trang Đăng ký phòng họp/xe: chọn xong hiện thẻ tên có avatar,
                      bấm X để bỏ người. Danh sách 112 người nên bỏ <select> cuộn tay.
                      CHỌN ĐƯỢC NHIỀU NGƯỜI: ô tìm kiếm không biến mất sau lần chọn
                      đầu, dropdown cũng không tự đóng — chọn liền tay 3-4 người. */}
                  <div className="relative" ref={assigneePickerRef}>
                    <div className="w-full min-h-[42px] px-3 py-2 border border-slate-200 rounded-xl flex flex-wrap items-center gap-1.5 focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500/40 bg-white">
                      {newAssignees.map((name) => (
                        <span key={name} className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200 rounded-full px-2.5 py-1 text-[10px] font-bold">
                          {name}
                          <button
                            type="button"
                            onClick={() => setNewAssignees(prev => prev.filter(n => n !== name))}
                            className="hover:text-rose-500 transition-colors cursor-pointer"
                          >
                            <X size={10} />
                          </button>
                        </span>
                      ))}
                      <div className="flex items-center gap-1.5 flex-1 min-w-[160px]">
                        <Search size={12} className="text-slate-400 shrink-0" />
                        <input
                          type="text"
                          value={assigneeSearch}
                          onChange={(e) => { setAssigneeSearch(e.target.value); setShowAssigneeDropdown(true); }}
                          onFocus={() => setShowAssigneeDropdown(true)}
                          placeholder={newAssignees.length > 0 ? "Thêm người nữa..." : "Tìm tên nhân viên hoặc bấm để chọn nhanh..."}
                          className="flex-1 min-w-0 py-1 outline-none text-xs font-semibold placeholder:font-normal"
                        />
                      </div>
                    </div>

                    {/* Giao cho từ 2 người trở lên thì nói TRƯỚC chuyện sẽ ra mấy thẻ,
                        để không ai bấm Tạo xong mới ngạc nhiên vì bảng có 3 thẻ. */}
                    {newAssignees.length > 1 && (
                      <p className="mt-1 text-[11px] font-semibold text-blue-600">
                        Sẽ tạo {newAssignees.length} việc giống nhau — mỗi người một việc riêng, tiến độ riêng.
                      </p>
                    )}

                    {showAssigneeDropdown && (
                      <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-xl shadow-premium z-20 max-h-56 overflow-y-auto animate-in fade-in duration-150">
                        {filteredAssignees.length === 0 ? (
                          <p className="text-center text-slate-400 text-[11px] italic py-4">Không tìm thấy nhân viên phù hợp.</p>
                        ) : (
                          filteredAssignees.map((emp) => (
                            <button
                              key={emp.id}
                              type="button"
                              // KHÔNG đóng dropdown sau khi chọn — còn chọn tiếp người
                              // thứ hai, thứ ba. Bấm ra ngoài mới đóng.
                              onClick={() => {
                                setNewAssignees(prev => prev.includes(emp.name) ? prev : [...prev, emp.name]);
                                setAssigneeSearch("");
                              }}
                              className="w-full flex items-center gap-2.5 px-4 py-2 hover:bg-slate-50 transition-colors text-left cursor-pointer"
                            >
                              <span className="w-6 h-6 rounded-full bg-gradient-to-br from-blue-500 to-cyan-400 text-white text-[9px] font-bold flex items-center justify-center shrink-0">
                                {emp.name.split(" ").filter(Boolean).map((n) => n[0]).join("").slice(0, 2).toUpperCase()}
                              </span>
                              <span className="flex-1 min-w-0">
                                <span className="block text-xs font-bold text-slate-700 truncate">{emp.name}</span>
                                <span className="block text-[10px] text-slate-400 font-semibold truncate">{emp.department || "Chưa xếp phòng"}{emp.role ? ` • ${emp.role}` : ""}</span>
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Trạng thái</label>
                  <select
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="planning">Kế hoạch</option>
                    <option value="in_progress">Đang làm</option>
                    <option value="pending_approval">Chờ duyệt</option>
                    <option value="need_revision">Cần sửa</option>
                    <option value="completed">Đã xong</option>
                    <option value="tracking">Update thông tin</option>
                  </select>
                </div>
              </div>

              {/* ─── DỰ ÁN + PHÂN LOẠI (danh mục ở Cài đặt -> Danh mục công việc) ───
                  Chọn TÊN dự án thì MÃ tự hiện ở ô bên cạnh: state chỉ giữ mã,
                  tên tra ngược lúc lưu nên hai giá trị không thể lệch nhau. */}
              {/* Chia ĐÔI như mọi hàng khác trong form. Trước đây hàng này để
                  lưới 3 cột (tên 2 phần, mã 1 phần) nên đường chia rơi vào ~66%
                  còn các hàng trên dưới chia ở 50% — nhìn so le hẳn ra. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Tên dự án</label>
                  <select
                    value={newProjectCode}
                    onChange={(e) => setNewProjectCode(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="">— Không thuộc dự án nào —</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.code}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Mã dự án</label>
                  <input
                    type="text"
                    readOnly
                    value={newProjectCode}
                    placeholder="Tự điền"
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none font-mono font-bold text-slate-600 bg-slate-50 placeholder:font-sans placeholder:font-medium placeholder:text-slate-300 cursor-not-allowed"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Nhóm công việc</label>
                  <select
                    value={newWorkGroup}
                    onChange={(e) => setNewWorkGroup(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="">— Chưa phân nhóm —</option>
                    {workGroups.map((g) => (
                      <option key={g.id} value={g.name}>{g.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Nguồn công việc</label>
                  <select
                    value={newWorkSource}
                    onChange={(e) => setNewWorkSource(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="">— Chưa xác định —</option>
                    {workSources.map((s) => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Start Date & Deadline */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Ngày bắt đầu</label>
                  <input
                    type="date"
                    value={newStartDate}
                    onChange={(e) => setNewStartDate(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium text-slate-800"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Deadline</label>
                  <input
                    type="date"
                    value={newDueDate}
                    onChange={(e) => setNewDueDate(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium text-slate-800"
                  />
                </div>
              </div>

              {/* Priority Segmented Control */}
              <div className="space-y-1">
                <label className="text-slate-500">Ưu tiên</label>
                <div className="flex gap-2">
                  {["Thấp", "Trung bình", "Cao"].map((p) => {
                    const isActive = newPriority === p;
                    let activeClass = "";
                    if (p === "Thấp") activeClass = "border-blue-500 bg-blue-50 text-blue-800 font-bold ring-1 ring-blue-500/20";
                    else if (p === "Trung bình") activeClass = "border-amber-500 bg-amber-50 text-amber-800 font-bold ring-1 ring-amber-500/20";
                    else activeClass = "border-rose-500 bg-rose-50 text-rose-800 font-bold ring-1 ring-rose-500/20";

                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setNewPriority(p)}
                        className={`flex-1 py-2.5 text-xs font-medium rounded-xl border text-center transition-all cursor-pointer ${
                          isActive ? activeClass : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                        }`}
                      >
                        {p}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Attached link & Notes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Link sản phẩm đính kèm</label>
                  <input
                    type="text"
                    placeholder="https://..."
                    value={newLink}
                    onChange={(e) => setNewLink(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium text-slate-800 placeholder:text-slate-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Ghi chú</label>
                  <input
                    type="text"
                    placeholder="Ghi chú thêm..."
                    value={newNotes}
                    onChange={(e) => setNewNotes(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium text-slate-800 placeholder:text-slate-400"
                  />
                </div>
              </div>

              {/* Tệp đính kèm — ngay dưới ô dán link. Giao cho nhiều người thì
                  cả mấy việc cùng trỏ vào một tệp, không nhân bản trong kho. */}
              <TaskAttachmentField
                files={newFiles}
                uploading={uploadingFile}
                error={fileErr}
                onPick={(fl) => handlePickFiles(fl, setNewFiles)}
                onRemove={(f) => handleRemoveFile(f, setNewFiles, true)}
                onOpen={handleOpenFile}
              />

              {/* Form Buttons */}
              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={closeCreateModal}
                  disabled={creatingTask}
                  className="flex-1 py-2.5 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  Hủy
                </button>
                {/* Khoá khi tệp đang lên: bấm Tạo giữa chừng thì việc được lưu
                    với danh sách tệp còn thiếu.
                    Khoá khi đang ghi: chặn cú bấm thứ hai tạo task trùng. */}
                <button
                  type="submit"
                  disabled={uploadingFile || creatingTask}
                  className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold rounded-xl transition-colors cursor-pointer shadow-md shadow-blue-500/10 flex items-center justify-center gap-2"
                >
                  {creatingTask && (
                    <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                  )}
                  {creatingTask
                    ? "Đang lưu..."
                    : uploadingFile
                    ? "Đang tải tệp..."
                    : "Tạo Task"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Task Modal */}
      {isEditModalOpen && editingTask && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          {/* max-w-5xl — BẰNG ĐÚNG modal "Tạo Task" ở trên: hai khung cùng một bộ
              trường mà rộng khác nhau thì bấm qua lại thấy giật. Đường đi:
              max-w-lg (512px) -> 3xl -> 5xl (1024px); 512px bóp các lưới 2-3 cột
              thành một cột dài lê thê, còn 3xl thì khối "Ý kiến trao đổi" ở cuối
              bị hẹp so với phần form.
              max-h + overflow-y-auto là phần QUAN TRỌNG cho màn hình nhỏ: trước
              đây modal không giới hạn chiều cao, laptop 13" hoặc cửa sổ thấp là
              nút "Lưu thay đổi" nằm ngoài màn hình và KHÔNG cuộn tới được. */}
          <div className="bg-white rounded-2xl w-full max-w-5xl max-h-[90vh] overflow-y-auto p-6 shadow-2xl border border-slate-100 space-y-4 animate-in fade-in-50 zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-heading font-extrabold text-sm text-slate-800">Chỉnh sửa công việc</h3>
              <button onClick={() => { setIsEditModalOpen(false); setEditingTask(null); }} className="text-slate-400 hover:text-slate-600 transition-colors">
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleUpdateTask} className="space-y-4 text-xs font-semibold text-slate-700">
              {/* Task Title */}
              <div className="space-y-1">
                <label className="text-slate-500">Tên công việc <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="Nhập tên công việc..."
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500/40 text-slate-800 font-medium placeholder:text-slate-400"
                />
              </div>

              {/* Description & AI suggest */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-slate-500">Mô tả</label>
                  <button
                    type="button"
                    onClick={handleAiSuggestEdit}
                    disabled={isAiSuggesting}
                    className="flex items-center gap-1.5 px-3 py-1 bg-indigo-50 hover:bg-indigo-100 disabled:bg-slate-50 text-[10px] text-indigo-600 disabled:text-slate-400 rounded-lg font-bold transition-all border border-indigo-150/50 cursor-pointer active:scale-95"
                  >
                    {isAiSuggesting ? "Đang tạo gợi ý..." : "✨ Gợi ý bằng AI"}
                  </button>
                </div>
                <textarea
                  placeholder="Mô tả chi tiết công việc..."
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  rows={3}
                  className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500/40 text-slate-800 font-medium placeholder:text-slate-400 resize-none"
                />
              </div>

              {/* Assignee & Status */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Người nhận <span className="text-rose-500">*</span></label>
                  <select
                    required
                    value={editAssignee}
                    onChange={(e) => setEditAssignee(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="">Chọn...</option>
                    {assignableEmployees.map((emp) => (
                      <option key={emp.id} value={emp.name}>
                        {emp.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Trạng thái</label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="planning">Kế hoạch</option>
                    <option value="in_progress">Đang làm</option>
                    <option value="pending_approval">Chờ duyệt</option>
                    <option value="need_revision">Cần sửa</option>
                    <option value="completed">Đã xong</option>
                    <option value="tracking">Update thông tin</option>
                  </select>
                </div>
              </div>

              {/* ─── DỰ ÁN + PHÂN LOẠI — giống hệt modal tạo mới ───
                  Task cũ (tạo trước migration 037) mở lên sẽ thấy 3 ô trống,
                  điền bổ sung rồi Lưu là xong, không cần chuyển đổi dữ liệu. */}
              {/* Chia ĐÔI như mọi hàng khác trong form. Trước đây hàng này để
                  lưới 3 cột (tên 2 phần, mã 1 phần) nên đường chia rơi vào ~66%
                  còn các hàng trên dưới chia ở 50% — nhìn so le hẳn ra. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Tên dự án</label>
                  <select
                    value={editProjectCode}
                    onChange={(e) => setEditProjectCode(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="">— Không thuộc dự án nào —</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.code}>{p.name}</option>
                    ))}
                    {/* Dự án đã bị xoá/tắt trong danh mục nhưng task vẫn đang gắn:
                        chèn lại một dòng để ô không nhảy về rỗng rồi âm thầm xoá
                        mất dự án của task khi người dùng bấm Lưu. */}
                    {editProjectCode && !projects.some(p => p.code === editProjectCode) && (
                      <option value={editProjectCode}>
                        {editingTask.project_name || editProjectCode} (không còn trong danh mục)
                      </option>
                    )}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Mã dự án</label>
                  <input
                    type="text"
                    readOnly
                    value={editProjectCode}
                    placeholder="Tự điền"
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none font-mono font-bold text-slate-600 bg-slate-50 placeholder:font-sans placeholder:font-medium placeholder:text-slate-300 cursor-not-allowed"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Nhóm công việc</label>
                  <select
                    value={editWorkGroup}
                    onChange={(e) => setEditWorkGroup(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="">— Chưa phân nhóm —</option>
                    {workGroups.map((g) => (
                      <option key={g.id} value={g.name}>{g.name}</option>
                    ))}
                    {editWorkGroup && !workGroups.some(g => g.name === editWorkGroup) && (
                      <option value={editWorkGroup}>{editWorkGroup} (không còn trong danh mục)</option>
                    )}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Nguồn công việc</label>
                  <select
                    value={editWorkSource}
                    onChange={(e) => setEditWorkSource(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 bg-white font-medium text-slate-800 cursor-pointer"
                  >
                    <option value="">— Chưa xác định —</option>
                    {workSources.map((s) => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                    {editWorkSource && !workSources.some(s => s.name === editWorkSource) && (
                      <option value={editWorkSource}>{editWorkSource} (không còn trong danh mục)</option>
                    )}
                  </select>
                </div>
              </div>

              {/* Start Date & Deadline — khoá khi đã ấn định, xem lockStartDate/lockDueDate */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Ngày bắt đầu</label>
                  <input
                    type="date"
                    value={editStartDate}
                    onChange={(e) => setEditStartDate(e.target.value)}
                    disabled={lockStartDate}
                    className={`w-full border rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium ${
                      lockStartDate
                        ? "border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed"
                        : "border-slate-200 text-slate-800"
                    }`}
                  />
                  {lockStartDate && (
                    <p className="text-[11px] text-slate-400">
                      Đã ấn định — chỉ cấp quản lý đổi được
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Deadline</label>
                  <input
                    type="date"
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                    disabled={lockDueDate}
                    className={`w-full border rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium ${
                      lockDueDate
                        ? "border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed"
                        : "border-slate-200 text-slate-800"
                    }`}
                  />
                  {lockDueDate && (
                    <p className="text-[11px] text-slate-400">
                      Đã ấn định — chỉ cấp quản lý đổi được
                    </p>
                  )}
                </div>
              </div>

              {/* Priority Segmented Control */}
              <div className="space-y-1">
                <label className="text-slate-500">Ưu tiên</label>
                <div className="flex gap-2">
                  {["Thấp", "Trung bình", "Cao"].map((p) => {
                    const isActive = editPriority === p;
                    let activeClass = "";
                    if (p === "Thấp") activeClass = "border-blue-500 bg-blue-50 text-blue-800 font-bold ring-1 ring-blue-500/20";
                    else if (p === "Trung bình") activeClass = "border-amber-500 bg-amber-50 text-amber-800 font-bold ring-1 ring-amber-500/20";
                    else activeClass = "border-rose-500 bg-rose-50 text-rose-800 font-bold ring-1 ring-rose-500/20";

                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setEditPriority(p)}
                        className={`flex-1 py-2.5 text-xs font-medium rounded-xl border text-center transition-all cursor-pointer ${
                          isActive ? activeClass : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                        }`}
                      >
                        {p}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Progress Slider — ray dày, phần đã làm tô màu, núm to cho dễ kéo,
                  vạch mốc mỗi 10% bấm thẳng được. Ray + nhãn mốc lùi vào 12px mỗi
                  bên (= nửa núm 24px) để tâm núm trùng đúng vạch mốc ở mọi giá trị.
                  Màu theo mức: 10–70% VÀNG (đang làm), 80–100% XANH LÁ (sắp/đã xong),
                  0% xám. Class viết nguyên chuỗi để Tailwind quét ra được. */}
              <div className="space-y-1">
                <label className="text-slate-500">Tiến độ công việc (%)</label>
                <div className="flex items-start gap-4">
                  <div className="flex-1">
                    <div className="relative h-8 flex items-center">
                      <div className="absolute left-3 right-3 h-3.5 rounded-full bg-slate-200 overflow-hidden shadow-inner">
                        <div
                          className={`h-full rounded-full bg-gradient-to-r transition-[width] duration-150 ${
                            pv >= 80 ? "from-emerald-500 to-emerald-600" : "from-amber-400 to-amber-500"
                          }`}
                          style={{ width: `${pv}%` }}
                        />
                      </div>
                      {/* Chấm mốc trên ray: 10 → 90 */}
                      <div className="absolute left-3 right-3 h-3.5 pointer-events-none">
                        {[10, 20, 30, 40, 50, 60, 70, 80, 90].map(p => (
                          <span
                            key={p}
                            className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1 h-1 rounded-full ${
                              pv >= p ? "bg-white/80" : "bg-slate-400"
                            }`}
                            style={{ left: `${p}%` }}
                          />
                        ))}
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="10"
                        value={pv}
                        disabled={isGroupEdit}
                        onChange={(e) => setEditProgress(Number(e.target.value))}
                        aria-label="Tiến độ công việc"
                        className={`relative w-full h-8 appearance-none bg-transparent cursor-pointer focus:outline-none
                          [&::-webkit-slider-runnable-track]:bg-transparent [&::-moz-range-track]:bg-transparent
                          [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-6 [&::-webkit-slider-thumb]:h-6
                          [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-4
                          [&::-webkit-slider-thumb]:border-solid [&::-webkit-slider-thumb]:shadow-md [&::-webkit-slider-thumb]:cursor-grab
                          [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-white
                          [&::-moz-range-thumb]:border-4 [&::-moz-range-thumb]:border-solid [&::-moz-range-thumb]:shadow-md
                          focus-visible:[&::-webkit-slider-thumb]:ring-4 ${
                          pv >= 80
                            ? "[&::-webkit-slider-thumb]:border-emerald-600 [&::-moz-range-thumb]:border-emerald-600 focus-visible:[&::-webkit-slider-thumb]:ring-emerald-500/30"
                            : pv > 0
                              ? "[&::-webkit-slider-thumb]:border-amber-500 [&::-moz-range-thumb]:border-amber-500 focus-visible:[&::-webkit-slider-thumb]:ring-amber-500/30"
                              : "[&::-webkit-slider-thumb]:border-slate-400 [&::-moz-range-thumb]:border-slate-400 focus-visible:[&::-webkit-slider-thumb]:ring-slate-400/30"
                        }`}
                      />
                    </div>
                    {/* Nhãn mốc — bấm vào là nhảy tới mốc đó */}
                    <div className="relative h-5 mx-3">
                      {[0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map(p => (
                        <button
                          key={p}
                          type="button"
                          disabled={isGroupEdit}
                          onClick={() => setEditProgress(p)}
                          className={`absolute top-0 -translate-x-1/2 text-[10px] leading-5 px-0.5 rounded cursor-pointer transition-colors ${
                            pv === p
                              ? (p >= 80 ? "font-black text-emerald-600" : p > 0 ? "font-black text-amber-600" : "font-black text-slate-600")
                              : pv > p
                                ? (pv >= 80 ? "font-bold text-emerald-500 hover:text-emerald-700" : "font-bold text-amber-500 hover:text-amber-700")
                                : "font-semibold text-slate-400 hover:text-slate-600"
                          }`}
                          style={{ left: `${p}%` }}
                        >
                          {p}%
                        </button>
                      ))}
                    </div>
                  </div>
                  {/* Ô % đặt ngang ray (h-8 = cao ray), rộng cố định để ray không
                      co giãn khi số đổi giữa 0% và 100% */}
                  <div className="h-8 flex items-center">
                    <span className={`w-16 text-center text-white font-black py-0.5 rounded-lg text-sm shadow-sm ${
                      pv >= 80 ? "bg-emerald-600" : pv > 0 ? "bg-amber-500" : "bg-slate-400"
                    }`}>{pv}%</span>
                  </div>
                </div>
              </div>

              {/* Attached link & Notes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-slate-500">Link sản phẩm đính kèm</label>
                  <input
                    type="text"
                    placeholder="https://..."
                    value={editLink}
                    onChange={(e) => setEditLink(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium text-slate-800 placeholder:text-slate-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-500">Ghi chú</label>
                  <input
                    type="text"
                    placeholder="Ghi chú thêm..."
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500/20 font-medium text-slate-800 placeholder:text-slate-400"
                  />
                </div>
              </div>

              {/* Tệp đính kèm. purge=false khi gỡ: tệp có thể đang được các việc
                  cùng đợt (giao cho người khác) dùng chung — chỉ bỏ khỏi việc
                  này, không xoá khỏi kho. */}
              <TaskAttachmentField
                files={editFiles}
                uploading={uploadingFile}
                error={fileErr}
                onPick={(fl) => handlePickFiles(fl, setEditFiles)}
                onRemove={(f) => handleRemoveFile(f, setEditFiles, false)}
                onOpen={handleOpenFile}
              />

              {/* Form Buttons */}
              <div className="flex justify-between items-center gap-3 pt-3 border-t border-slate-100">
                {/* Delete button only for managers */}
                {canManageTasks ? (
                  <button
                    type="button"
                    onClick={() => handleDeleteTask(editingTask.id)}
                    className="py-2.5 px-4 bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold rounded-xl border border-rose-200 transition-colors cursor-pointer active:scale-95 flex items-center gap-1"
                  >
                    Xóa Task
                  </button>
                ) : (
                  <div></div>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => { setIsEditModalOpen(false); setEditingTask(null); }}
                    className="py-2.5 px-5 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Hủy
                  </button>
                  {/* Phê duyệt = đường tắt tương đương kéo thẻ sang cột "Đã hoàn
                      thành": lưu các sửa đổi đang có rồi ép status=completed,
                      progress=100. Cùng gate canManageTasks với handleDrop. Việc
                      đã xong rồi thì ẩn — không còn gì để duyệt. */}
                  {canManageTasks && editStatus !== "completed" && (
                    <button
                      type="button"
                      onClick={(e) => handleUpdateTask(e, { status: "completed", progress: 100 })}
                      className="py-2.5 px-5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl transition-colors cursor-pointer shadow-md shadow-emerald-500/10 flex items-center gap-1.5 active:scale-95"
                    >
                      <CheckCircle2 size={14} /> Phê duyệt hoàn thành
                    </button>
                  )}
                  <button
                    type="submit"
                    className="py-2.5 px-6 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl transition-colors cursor-pointer shadow-md shadow-blue-500/10"
                  >
                    Lưu thay đổi
                  </button>
                </div>
              </div>
            </form>

            {/* Ý KIẾN TRAO ĐỔI — NẰM NGOÀI </form> LÀ CỐ Ý: ô nhập ý kiến đặt
                trong form sẽ khiến nút gửi/phím Enter submit nhầm "Lưu thay đổi".
                Chỉ có ở modal SỬA, không có ở modal TẠO — lúc tạo chưa có id. */}
            {/* KPI: đầu mục con, cờ hoãn — cũng ngoài </form> cùng lý do. key theo
                id để mở việc khác thì state trong panel làm lại từ đầu. */}
            <TaskKpiPanel
              key={editingTask.id}
              task={editingTask}
              allTasks={tasks}
              employees={assignableEmployees}
              canManage={canManageTasks}
              onChanged={fetchTasks}
              notifyAssignee={notifyAssignee}
            />
            <TaskCommentPanel
              taskId={editingTask.id}
              me={currentUser ? { email: currentUser.email, name: currentUser.name, role: currentUser.role } : null}
              onCountChange={(id, count) =>
                setCommentCounts((prev) => (prev[id] === count ? prev : { ...prev, [id]: count }))
              }
            />
          </div>
        </div>
      )}

      {/* ─── KHUNG XEM TỆP ĐÍNH KÈM ───
          z-[60] để nằm TRÊN hai modal Tạo/Sửa (z-50) — xem tệp là thao tác mở
          từ trong form, không được để form đè lên. Bấm nền tối hoặc phím Esc là
          đóng; bấm vào chính khung thì không (stopPropagation). */}
      {previewLoading && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/30">
          <Loader2 size={28} className="animate-spin text-white" />
        </div>
      )}

      {preview && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setPreview(null)}
        >
          <div
            className="bg-white rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 px-5 py-3 border-b border-slate-100 shrink-0">
              <Paperclip size={14} className="text-slate-400 shrink-0" />
              <h3 className="font-heading font-extrabold text-xs text-slate-800 truncate flex-1 min-w-0">
                {preview.file.name}
              </h3>
              {/* Vẫn giữ đường mở tab mới: ảnh bản vẽ khổ lớn xem trong khung này
                  vẫn bé, có người cần phóng to hết cỡ hoặc tải về. */}
              <a
                href={preview.url}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 text-[11px] font-bold text-blue-600 hover:text-blue-700 flex items-center gap-1"
              >
                Mở tab mới
              </a>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="shrink-0 text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-auto bg-slate-50 flex items-center justify-center p-3">
              {isImageName(preview.file.name) ? (
                // Thẻ <img> thường, KHÔNG dùng next/image: đây là link ký có hạn
                // trỏ sang miền Supabase, đưa qua bộ tối ưu ảnh của Next chỉ tổ
                // hỏng link và tốn thêm một chặng mạng.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={preview.url}
                  alt={preview.file.name}
                  className="max-w-full max-h-[78vh] object-contain rounded-lg"
                />
              ) : (
                <iframe
                  src={preview.url}
                  title={preview.file.name}
                  className="w-full h-[78vh] rounded-lg bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Popup xác nhận xoá công việc — thay window.confirm, hiện giữa màn hình */}
      {(deleteTaskId || showBulkDelete) && (
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-[70] flex items-center justify-center p-4"
          onClick={() => { if (!deletingTask) { setDeleteTaskId(null); setShowBulkDelete(false); } }}
        >
          <div
            className="bg-white w-full max-w-sm rounded-2xl shadow-2xl border border-slate-100 overflow-hidden animate-in fade-in-50 zoom-in-95 duration-150 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-rose-600 text-white px-6 py-4 flex items-center justify-between gap-3">
              <h3 className="font-heading font-black text-sm flex items-center gap-2">
                <Trash2 size={16} /> Xoá công việc
              </h3>
              <button
                type="button"
                onClick={() => { setDeleteTaskId(null); setShowBulkDelete(false); }}
                disabled={deletingTask}
                className="text-white/80 hover:text-white disabled:opacity-50"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6">
              <p className="text-xs text-slate-600 font-semibold leading-relaxed">
                {showBulkDelete
                  ? `Xoá vĩnh viễn ${filteredTasks.length} công việc đang hiện trên bảng (theo bộ lọc hiện tại), kèm tệp đính kèm?`
                  : "Bạn có chắc chắn muốn xoá công việc này?"}{" "}
                <span className="text-rose-600">Dữ liệu sẽ xoá trên hệ thống.</span>
              </p>
            </div>

            <div className="px-6 pb-5 pt-1 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => { setDeleteTaskId(null); setShowBulkDelete(false); }}
                disabled={deletingTask}
                className="px-4 py-2 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-slate-50 text-xs disabled:opacity-50"
              >
                Huỷ
              </button>
              <button
                type="button"
                onClick={showBulkDelete ? confirmBulkDelete : confirmDeleteTask}
                disabled={deletingTask}
                className="flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 text-white font-bold rounded-xl shadow-md transition-all active:scale-95 text-xs"
              >
                {deletingTask ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                {deletingTask ? "Đang xoá..." : "Xoá công việc"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
