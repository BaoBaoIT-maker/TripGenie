"use client";

import { use, useState, useEffect, useRef } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useCrawlJobDetail,
  useCrawlJobLogs,
  useCrawlCandidates,
  useCancelCrawlJob,
  useRetryCrawlJob,
  useReviewCandidates,
  useImportCandidates,
  useCrawlerWorkerStatus,
  useStartCrawlerWorker,
} from "@/features/admin/hooks/use-admin";
import {
  CandidateReviewStatus,
  CrawlJobStatus,
} from "@/types/admin";
import { formatAdminDateTime, ADMIN_UI_CONSTANTS } from "@/features/admin/admin.constants";

const STATUS_BADGE_META: Record<
  CrawlJobStatus,
  { label: string; bg: string; text: string; border: string; icon: string }
> = {
  PENDING: {
    label: "Đang chờ worker",
    bg: "bg-amber-50",
    text: "text-amber-700",
    border: "border-amber-200",
    icon: "fa-regular fa-clock",
  },
  RUNNING: {
    label: "Đang cào dữ liệu",
    bg: "bg-blue-50",
    text: "text-blue-700",
    border: "border-blue-200",
    icon: "fa-solid fa-spinner fa-spin",
  },
  COMPLETED: {
    label: "Hoàn tất",
    bg: "bg-emerald-50",
    text: "text-emerald-700",
    border: "border-emerald-200",
    icon: "fa-solid fa-check-circle",
  },
  FAILED: {
    label: "Thất bại",
    bg: "bg-rose-50",
    text: "text-rose-700",
    border: "border-rose-200",
    icon: "fa-solid fa-triangle-exclamation",
  },
  CANCELLED: {
    label: "Đã hủy",
    bg: "bg-slate-50",
    text: "text-slate-600",
    border: "border-slate-200",
    icon: "fa-solid fa-ban",
  },
};

const REVIEW_FILTER_LABELS: Record<string, string> = {
  ALL: "Tất cả trạng thái duyệt",
  PENDING: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  REJECTED: "Đã từ chối",
};

const IMPORT_FILTER_LABELS: Record<string, string> = {
  ALL: "Tất cả trạng thái nạp",
  NOT_IMPORTED: "Chưa nạp",
  IMPORTED: "Đã nạp",
  DUPLICATE: "Trùng lặp",
  ERROR: "Lỗi nạp",
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default function AdminCrawlJobDetailPage({ params }: PageProps) {
  const resolvedParams = use(params);
  const jobId = resolvedParams.id;

  const [page, setPage] = useState(1);
  const [filterReview, setFilterReview] = useState<string>("ALL");
  const [filterImport, setFilterImport] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(true);

  const logsEndRef = useRef<HTMLDivElement | null>(null);

  // Queries
  const { data: job, isLoading: isJobLoading, isError: isJobError, refetch: refetchJob } = useCrawlJobDetail(jobId);
  const { data: workerStatus } = useCrawlerWorkerStatus();
  const isJobActive = job?.status === "RUNNING" || job?.status === "PENDING";
  const { data: logs } = useCrawlJobLogs(jobId, isJobActive);
  const { data: candidatesData, isLoading: isCandidatesLoading, isError: isCandidatesError, refetch: refetchCandidates } =
    useCrawlCandidates(
      jobId,
      {
        page,
        limit: 20,
        reviewStatus: filterReview === "ALL" ? undefined : filterReview,
        importStatus: filterImport === "ALL" ? undefined : filterImport,
        search: searchTerm.trim() || undefined,
      },
      isJobActive
    );

  // Tự động tải lại bảng ứng viên khi job hoàn tất hoặc số lượng thu thập thay đổi
  useEffect(() => {
    if (job?.collectedCount && job.collectedCount > 0) {
      refetchCandidates();
    }
  }, [job?.status, job?.collectedCount, refetchCandidates]);

  // Mutations
  const cancelJobMutation = useCancelCrawlJob();
  const retryJobMutation = useRetryCrawlJob();
  const reviewMutation = useReviewCandidates(jobId);
  const importMutation = useImportCandidates(jobId);
  const startWorkerMutation = useStartCrawlerWorker();

  // Auto-scroll logs
  useEffect(() => {
    if (showLogs && logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, showLogs]);

  const handleSelectAll = (checked: boolean) => {
    if (checked && candidatesData?.items) {
      setSelectedIds(candidatesData.items.map((c) => c.id));
    } else {
      setSelectedIds([]);
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleBulkReview = (status: CandidateReviewStatus) => {
    if (selectedIds.length === 0) return;
    reviewMutation.mutate(
      {
        candidateIds: selectedIds,
        reviewStatus: status,
      },
      {
        onSuccess: () => {
          setSelectedIds([]);
        },
      }
    );
  };

  const handleSingleReview = (id: string, status: CandidateReviewStatus) => {
    reviewMutation.mutate({
      candidateIds: [id],
      reviewStatus: status,
    });
  };

  const handleImportApproved = () => {
    importMutation.mutate({});
  };

  if (isJobError) {
    return <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-rose-900">
      <p>Không tải được yêu cầu cào dữ liệu. Hãy kiểm tra kết nối hoặc quyền truy cập.</p>
      <button type="button" onClick={() => refetchJob()} className="mt-3 underline">Thử lại</button>
    </div>;
  }

  if (isJobLoading && !job) {
    return (
      <div className="py-24 text-center text-slate-400">
        <i className="fa-solid fa-spinner fa-spin text-3xl mb-3 text-[#0194F3]" />
        <p className="text-sm font-semibold">Đang tải thông tin yêu cầu cào...</p>
      </div>
    );
  }

  if (!job) {
    return (
      <div className="py-24 text-center text-slate-500">
        <i className="fa-solid fa-circle-exclamation text-4xl mb-3 text-rose-500" />
        <h2 className="text-lg font-bold text-slate-800">
          Không tìm thấy yêu cầu cào dữ liệu
        </h2>
        <Link
          href="/admin/crawler"
          className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm font-semibold hover:bg-slate-200 transition-colors"
        >
          <i className="fa-solid fa-arrow-left text-xs" />
          <span>Quay lại danh sách</span>
        </Link>
      </div>
    );
  }

  const meta = STATUS_BADGE_META[job.status];
  const progressPct =
    job.targetTotal > 0
      ? Math.min(100, Math.round((job.collectedCount / job.targetTotal) * 100))
      : 0;

  const allSelected =
    candidatesData?.items &&
    candidatesData.items.length > 0 &&
    candidatesData.items.every((c) => selectedIds.includes(c.id));

  return (
    <div className="space-y-6">
      {job.lastError && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">{job.lastError}</p>}
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <Link
            href="/admin/crawler"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-[#0194F3] transition-colors mb-2"
          >
            <i className="fa-solid fa-arrow-left text-[11px]" />
            <span>Quay lại danh sách yêu cầu</span>
          </Link>

          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-black tracking-tight text-slate-900">
              Chi tiết cào: {job.areaName || job.province}
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${meta.bg} ${meta.text} ${meta.border}`}
            >
              <i className={meta.icon} />
              <span>{meta.label}</span>
            </span>
          </div>

          <p className="mt-1 text-xs text-slate-500 font-mono">
            Job ID: {job.id} • Lần thử hiện tại (Attempt): {job.activeAttemptId || "Gốc"}
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2">
          {isJobActive && (
            <button
              type="button"
              disabled={cancelJobMutation.isPending || Boolean(job.cancelRequestedAt)}
              onClick={() => cancelJobMutation.mutate(job.id)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-all shadow-2xs active:scale-95 disabled:opacity-50"
            >
              {cancelJobMutation.isPending || job.cancelRequestedAt ? (
                <>
                  <i className="fa-solid fa-spinner fa-spin text-xs" />
                  <span>Đang hủy...</span>
                </>
              ) : (
                <>
                  <i className="fa-solid fa-stop text-xs" />
                  <span>Hủy yêu cầu</span>
                </>
              )}
            </button>
          )}

          {(job.status === "FAILED" || job.status === "CANCELLED") && (
            <button
              type="button"
              disabled={retryJobMutation.isPending}
              onClick={() => retryJobMutation.mutate(job.id)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0194F3] hover:bg-[#0185db] text-white text-xs font-bold transition-all shadow-2xs active:scale-95 disabled:opacity-50"
            >
              <i className="fa-solid fa-rotate-right text-xs" />
              <span>Thử lại từ Checkpoint</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowLogs(!showLogs)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition-colors ${
              showLogs
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
            }`}
          >
            <i className="fa-solid fa-terminal text-xs" />
            <span>{showLogs ? "Ẩn Terminal" : "Mở Terminal"}</span>
          </button>
        </div>
      </div>

      {/* Progress & Stat Cards */}
      {job.status === "PENDING" && workerStatus?.state === "OFFLINE" && (
        <div className="p-4 rounded-2xl bg-amber-50/90 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <i className="fa-solid fa-triangle-exclamation text-amber-600 text-lg mt-0.5" />
            <div className="text-xs text-amber-900">
              <p className="font-bold text-sm">Máy trạm Windows đang ngoại tuyến (Offline)</p>
              <p className="mt-0.5">
                Yêu cầu đã nằm trong hàng đợi Redis và sẽ tự động chạy ngay khi máy trạm trực tuyến.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => startWorkerMutation.mutate()}
            disabled={startWorkerMutation.isPending}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-all active:scale-95 disabled:opacity-60 shrink-0"
          >
            {startWorkerMutation.isPending ? (
              <>
                <i className="fa-solid fa-spinner fa-spin" />
                <span>Đang khởi động...</span>
              </>
            ) : (
              <>
                <i className="fa-solid fa-power-off" />
                <span>Khởi động máy trạm</span>
              </>
            )}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* Progress Card */}
        <div className="md:col-span-4 p-5 rounded-2xl bg-white border border-slate-200/80 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Tiến độ thu thập thực tế
              </span>
              <div className="text-2xl font-black text-slate-900 mt-0.5">
                {job.collectedCount}{" "}
                <span className="text-sm font-medium text-slate-400">
                  / {job.targetTotal} địa điểm mục tiêu
                </span>
              </div>
            </div>
            <div className="text-3xl font-black text-[#0194F3]">
              {progressPct}%
            </div>
          </div>

          <div className="w-full h-3 rounded-full bg-slate-100 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                job.status === "COMPLETED"
                  ? "bg-emerald-500"
                  : job.status === "FAILED"
                  ? "bg-rose-500"
                  : "bg-[#0194F3]"
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500 pt-1 flex-wrap gap-2">
            <span>
              Bắt đầu:{" "}
              <strong>
                {job.startedAt ? formatAdminDateTime(job.startedAt) : "Đang chờ"}
              </strong>
            </span>
            <span>
              Người tạo: <strong>{job.creator?.fullName || "Admin"}</strong>
            </span>
            {job.completedAt && (
              <span>
                Hoàn thành:{" "}
                <strong>{formatAdminDateTime(job.completedAt)}</strong>
              </span>
            )}
          </div>
        </div>

        {/* 4 Stat Badges */}
        <div className="p-4 rounded-2xl bg-amber-50/60 border border-amber-200/80">
          <span className="text-xs font-bold uppercase tracking-wider text-amber-700">
            Chờ kiểm duyệt
          </span>
          <div className="text-2xl font-black text-amber-900 mt-1">
            {job.pendingReviewCount}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-emerald-50/60 border border-emerald-200/80">
          <span className="text-xs font-bold uppercase tracking-wider text-emerald-700">
            Đã duyệt (Sẵn sàng nạp)
          </span>
          <div className="text-2xl font-black text-emerald-900 mt-1">
            {job.approvedCount}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-rose-50/60 border border-rose-200/80">
          <span className="text-xs font-bold uppercase tracking-wider text-rose-700">
            Đã loại bỏ / Từ chối
          </span>
          <div className="text-2xl font-black text-rose-900 mt-1">
            {job.rejectedCount}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-blue-50/60 border border-blue-200/80">
          <span className="text-xs font-bold uppercase tracking-wider text-blue-700">
            Đã nạp vào kho chính
          </span>
          <div className="text-2xl font-black text-blue-900 mt-1">
            {job.importedCount}
          </div>
        </div>
      </div>

      {/* Live Terminal Log Pane */}
      {showLogs && (
        <div className="rounded-2xl bg-slate-950 border border-slate-800 shadow-md overflow-hidden text-slate-100">
          <div className="px-4 py-2.5 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="size-3 rounded-full bg-rose-500 inline-block" />
              <span className="size-3 rounded-full bg-amber-500 inline-block" />
              <span className="size-3 rounded-full bg-emerald-500 inline-block" />
              <span className="ml-2 font-mono text-xs text-slate-400">
                crawler-worker-console // {job.id}
              </span>
            </div>
            <span className="text-[11px] text-slate-400 font-mono">
              {logs?.length || 0} dòng
            </span>
          </div>

          <div className="p-4 font-mono text-xs h-56 overflow-y-auto space-y-1 scrollbar-thin scrollbar-thumb-slate-800">
            {logs && logs.length > 0 ? (
              logs.map((line, idx) => (
                <div
                  key={idx}
                  className={
                    line.includes("❌")
                      ? "text-rose-400"
                      : line.includes("⚠️")
                      ? "text-amber-300"
                      : line.includes("✅")
                      ? "text-emerald-400"
                      : "text-slate-300"
                  }
                >
                  {line}
                </div>
              ))
            ) : (
              <div className="text-slate-500 italic">
                Chưa có nhật ký hoạt động hoặc worker đang chờ tín hiệu...
              </div>
            )}
            <div ref={logsEndRef} />
          </div>
        </div>
      )}

      {/* Candidates Table & Management */}
      <div className="space-y-4">
        {/* Action Header & Bulk Buttons */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-4 rounded-2xl bg-white border border-slate-200/80 shadow-xs">
          <div className="flex items-center gap-3 flex-wrap">
            <h2 className="font-bold text-slate-900 text-base">
              Danh sách ứng viên thu thập ({candidatesData?.meta?.total ?? 0})
            </h2>

            {/* Filter review */}
            <Select
              value={filterReview}
              onValueChange={(val) => {
                setFilterReview(val || "ALL");
                setPage(1);
              }}
            >
              <SelectTrigger
                aria-label="Lọc theo trạng thái duyệt"
                className="h-10 min-w-[185px] px-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-white focus-visible:border-[#0194F3] focus-visible:ring-[#0194F3]/15 transition-colors cursor-pointer"
              >
                <SelectValue>
                  {REVIEW_FILTER_LABELS[filterReview] ?? "Tất cả trạng thái duyệt"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                align="start"
                alignItemWithTrigger={false}
                className="rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
              >
                <SelectItem value="ALL" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Tất cả trạng thái duyệt
                </SelectItem>
                <SelectItem value="PENDING" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Chờ duyệt
                </SelectItem>
                <SelectItem value="APPROVED" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Đã duyệt
                </SelectItem>
                <SelectItem value="REJECTED" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Đã từ chối
                </SelectItem>
              </SelectContent>
            </Select>

            {/* Filter import */}
            <Select
              value={filterImport}
              onValueChange={(val) => {
                setFilterImport(val || "ALL");
                setPage(1);
              }}
            >
              <SelectTrigger
                aria-label="Lọc theo trạng thái nạp"
                className="h-10 min-w-[175px] px-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-white focus-visible:border-[#0194F3] focus-visible:ring-[#0194F3]/15 transition-colors cursor-pointer"
              >
                <SelectValue>
                  {IMPORT_FILTER_LABELS[filterImport] ?? "Tất cả trạng thái nạp"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                align="start"
                alignItemWithTrigger={false}
                className="rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
              >
                <SelectItem value="ALL" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Tất cả trạng thái nạp
                </SelectItem>
                <SelectItem value="NOT_IMPORTED" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Chưa nạp
                </SelectItem>
                <SelectItem value="IMPORTED" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Đã nạp
                </SelectItem>
                <SelectItem value="DUPLICATE" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Trùng lặp
                </SelectItem>
                <SelectItem value="ERROR" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                  Lỗi nạp
                </SelectItem>
              </SelectContent>
            </Select>

            {/* Search */}
            <input
              type="text"
              placeholder="Tìm theo tên quán..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setPage(1);
              }}
              className="h-10 px-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs font-medium text-slate-700 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-[#0194F3] focus:ring-2 focus:ring-[#0194F3]/15 min-w-[200px] transition-colors"
            />
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-2 flex-wrap">
            {job.pendingReviewCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  reviewMutation.mutate(
                    {
                      reviewStatus: "APPROVED",
                      applyToAllPending: true,
                    },
                    {
                      onSuccess: () => setSelectedIds([]),
                    }
                  )
                }
                disabled={reviewMutation.isPending}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs active:scale-95 disabled:opacity-50"
              >
                <i className="fa-solid fa-check-double text-xs" />
                <span>Duyệt tất cả đang chờ ({job.pendingReviewCount})</span>
              </button>
            )}

            {selectedIds.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => handleBulkReview("APPROVED")}
                  disabled={reviewMutation.isPending}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-2xs"
                >
                  <i className="fa-solid fa-check text-xs" />
                  <span>Duyệt ({selectedIds.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkReview("REJECTED")}
                  disabled={reviewMutation.isPending}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-all shadow-2xs"
                >
                  <i className="fa-solid fa-xmark text-xs" />
                  <span>Từ chối ({selectedIds.length})</span>
                </button>
              </>
            )}

            {job.approvedCount > 0 && (
              <button
                type="button"
                onClick={handleImportApproved}
                disabled={importMutation.isPending}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0194F3] hover:bg-[#0185db] text-white text-xs font-bold transition-all shadow-sm active:scale-95 disabled:opacity-50"
              >
                {importMutation.isPending ? (
                  <>
                    <i className="fa-solid fa-spinner fa-spin text-xs" />
                    <span>Đang nạp vào DB...</span>
                  </>
                ) : (
                  <>
                    <i className="fa-solid fa-file-import text-xs" />
                    <span>Nạp các quán ĐÃ DUYỆT vào hệ thống</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Candidates Table */}
        <div className="rounded-2xl bg-white border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50/75 border-b border-slate-200/80 text-xs font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3.5 w-10">
                    <input
                      type="checkbox"
                      checked={Boolean(allSelected)}
                      onChange={(e) => handleSelectAll(e.target.checked)}
                      className="size-4 rounded text-[#0194F3] border-slate-300"
                    />
                  </th>
                  <th className="px-4 py-3.5">Ảnh</th>
                  <th className="px-4 py-3.5">Địa điểm & Địa chỉ</th>
                  <th className="px-4 py-3.5">Đánh giá / Danh mục</th>
                  <th className="px-4 py-3.5">Trạng thái duyệt</th>
                  <th className="px-4 py-3.5">Trạng thái nạp</th>
                  <th className="px-4 py-3.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {isCandidatesLoading ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-12 text-center text-slate-400">
                      <i className="fa-solid fa-spinner fa-spin text-2xl mb-2 text-[#0194F3]" />
                      <p className="text-xs font-medium">Đang tải danh sách ứng viên...</p>
                    </td>
                  </tr>
                ) : isCandidatesError ? (
                  <tr><td colSpan={7} className="px-5 py-12 text-center text-rose-800" role="alert">
                    <p>Không tải được danh sách ứng viên.</p>
                    <button type="button" onClick={() => refetchCandidates()} className="mt-2 underline">Thử lại</button>
                  </td></tr>
                ) : !candidatesData?.items || candidatesData.items.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-12 text-center text-slate-400">
                      <i className="fa-solid fa-map-pin text-3xl mb-2 text-slate-300" />
                      <p className="text-xs font-medium">
                        Chưa có ứng viên nào phù hợp bộ lọc.
                      </p>
                    </td>
                  </tr>
                ) : (
                  candidatesData.items.map((cand) => {
                    const raw = cand.rawData;
                    const name = raw.name || raw.title || "Địa điểm chưa đặt tên";
                    const photo =
                      (raw.photos && raw.photos[0]) ||
                      (raw.images && raw.images[0]) ||
                      ADMIN_UI_CONSTANTS.FALLBACK_PLACE_IMAGE;
                    const isSelected = selectedIds.includes(cand.id);

                    return (
                      <tr
                        key={cand.id}
                        className={`hover:bg-slate-50/75 transition-colors ${
                          isSelected ? "bg-blue-50/40" : ""
                        }`}
                      >
                        <td className="px-4 py-3.5">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleSelect(cand.id)}
                            className="size-4 rounded text-[#0194F3] border-slate-300"
                          />
                        </td>

                        <td className="px-4 py-3.5 w-16">
                          <div className="size-12 rounded-xl overflow-hidden bg-slate-100 relative shrink-0 border border-slate-200/80">
                            {photo ? (
                              <Image
                                src={photo}
                                alt={name}
                                fill
                                unoptimized
                                className="object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-slate-400 text-xs">
                                No img
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 max-w-xs">
                          <div className="font-bold text-slate-900 line-clamp-1">
                            {name}
                          </div>
                          <div className="text-xs text-slate-500 line-clamp-1 mt-0.5">
                            {raw.address || "Việt Nam"}
                          </div>
                          {raw.googleMapsUrl && (
                            <a
                              href={raw.googleMapsUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[11px] text-[#0194F3] hover:underline inline-flex items-center gap-1 mt-0.5"
                            >
                              <span>Google Maps</span>
                              <i className="fa-solid fa-arrow-up-right-from-square text-[9px]" />
                            </a>
                          )}
                        </td>

                        <td className="px-4 py-3.5 text-xs">
                          <div className="font-semibold text-slate-800">
                            {raw.categoryName || raw.categorySlug || "Địa điểm"}
                          </div>
                          <div className="text-amber-600 font-bold flex items-center gap-1 mt-0.5">
                            <i className="fa-solid fa-star text-[10px]" />
                            <span>{raw.rating || raw.ratingAvg || "Mới"}</span>
                            <span className="text-slate-400 font-normal">
                              ({raw.reviewCount || 0} reviews)
                            </span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5">
                          {cand.reviewStatus === "APPROVED" ? (
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Đã duyệt
                            </span>
                          ) : cand.reviewStatus === "REJECTED" ? (
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              Từ chối
                            </span>
                          ) : (
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                              Chờ duyệt
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3.5">
                          {cand.importStatus === "IMPORTED" ? (
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">
                              Đã nạp vào DB
                            </span>
                          ) : cand.importStatus === "DUPLICATE" ? (
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200">
                              Trùng lặp
                            </span>
                          ) : cand.importStatus === "ERROR" ? (
                            <span
                              title={cand.importError || "Lỗi nạp"}
                              className="px-2.5 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200 cursor-help"
                            >
                              Lỗi nạp
                            </span>
                          ) : (
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-50 text-slate-500 border border-slate-200">
                              Chưa nạp
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {cand.reviewStatus !== "APPROVED" && (
                              <button
                                type="button"
                                title="Duyệt ứng viên này"
                                onClick={() => handleSingleReview(cand.id, "APPROVED")}
                                className="size-8 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 flex items-center justify-center transition-colors"
                              >
                                <i className="fa-solid fa-check text-xs" />
                              </button>
                            )}
                            {cand.reviewStatus !== "REJECTED" && (
                              <button
                                type="button"
                                title="Từ chối ứng viên này"
                                onClick={() => handleSingleReview(cand.id, "REJECTED")}
                                className="size-8 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 flex items-center justify-center transition-colors"
                              >
                                <i className="fa-solid fa-xmark text-xs" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {(candidatesData?.meta?.totalPages ?? 1) > 1 && (
            <div className="px-5 py-3.5 border-t border-slate-100 flex items-center justify-between text-xs">
              <span className="text-slate-500 font-medium">
                Trang {candidatesData?.meta?.page ?? page} / {candidatesData?.meta?.totalPages ?? 1}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 font-medium disabled:opacity-40 hover:bg-slate-50"
                >
                  Trước
                </button>
                <button
                  type="button"
                  disabled={page >= (candidatesData?.meta?.totalPages ?? 1)}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 font-medium disabled:opacity-40 hover:bg-slate-50"
                >
                  Sau
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
