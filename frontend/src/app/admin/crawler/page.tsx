"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useCrawlerOptions,
  useCrawlerWorkerStatus,
  useCrawlJobs,
  useCreateCrawlJob,
  useStartCrawlerWorker,
} from "@/features/admin/hooks/use-admin";
import { CrawlJobStatus } from "@/types/admin";
import { formatAdminDateTime } from "@/features/admin/admin.constants";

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

const PROVINCE_FILTER_LABELS: Record<string, string> = {
  ALL: "Tất cả tỉnh thành",
  DANANG: "Đà Nẵng",
  HCMC: "TP. Hồ Chí Minh",
  LAMDONG: "Lâm Đồng (Đà Lạt)",
  ANGIANG: "An Giang",
};

const JOB_STATUS_FILTER_LABELS: Record<string, string> = {
  ALL: "Tất cả trạng thái",
  PENDING: "Đang chờ",
  RUNNING: "Đang cào",
  COMPLETED: "Hoàn tất",
  FAILED: "Thất bại",
  CANCELLED: "Đã hủy",
};

export default function AdminCrawlerPage() {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [selectedProvince, setSelectedProvince] = useState<string>("ALL");
  const [selectedStatus, setSelectedStatus] = useState<string>("ALL");
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Form states
  const [formProvince, setFormProvince] = useState("DANANG");
  const [formTopic, setFormTopic] = useState("ALL");
  const [formTargetTotal, setFormTargetTotal] = useState(200);
  const [formCustomQuery, setFormCustomQuery] = useState("");
  const [formHeadless, setFormHeadless] = useState(true);
  const [workerStartError, setWorkerStartError] = useState<string | null>(null);
  const [isBootingWorker, setIsBootingWorker] = useState(false);

  const { data: optionsData } = useCrawlerOptions();
  const { data: workerStatus, isLoading: isWorkerLoading } =
    useCrawlerWorkerStatus(isBootingWorker);
  const { data: jobsData, isLoading: isJobsLoading, isError: isJobsError, refetch: refetchJobs } = useCrawlJobs({
    page,
    limit: 15,
    province: selectedProvince === "ALL" ? undefined : selectedProvince,
    status: selectedStatus === "ALL" ? undefined : selectedStatus,
  });

  const createJobMutation = useCreateCrawlJob();
  const startWorkerMutation = useStartCrawlerWorker();

  // Theo dõi tiến trình khởi động cho đến khi worker phát heartbeat online
  useEffect(() => {
    if (!isBootingWorker) return;

    if (workerStatus?.state && workerStatus.state !== "OFFLINE") {
      const doneTimer = setTimeout(() => {
        setIsBootingWorker(false);
        toast.success("Máy trạm Windows đã trực tuyến và sẵn sàng!");
      }, 300);
      return () => clearTimeout(doneTimer);
    }

    const timeoutTimer = setTimeout(() => {
      setIsBootingWorker(false);
      setWorkerStartError(
        "Khởi động quá thời gian chờ (25s). Vui lòng kiểm tra kết nối Redis hoặc Database trên máy trạm."
      );
    }, 25000);

    return () => {
      clearTimeout(timeoutTimer);
    };
  }, [isBootingWorker, workerStatus?.state]);

  const handleStartWorker = () => {
    if (startWorkerMutation.isPending || isBootingWorker) return;
    setWorkerStartError(null);
    setIsBootingWorker(true);
    startWorkerMutation.mutate(undefined, {
      onSuccess: (res) => {
        if (res.alreadyRunning) {
          setIsBootingWorker(false);
        }
      },
      onError: (err) => {
        setIsBootingWorker(false);
        const msg =
          err instanceof Error && err.message
            ? err.message
            : "Không thể khởi động máy trạm. Vui lòng kiểm tra Playwright hoặc trình duyệt Brave.";
        setWorkerStartError(msg);
      },
    });
  };

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createJobMutation.isPending) return;

    createJobMutation.mutate(
      {
        province: formProvince,
        topic: formTopic,
        targetTotal: Number(formTargetTotal) || 200,
        customQuery: formCustomQuery.trim() || undefined,
        headless: formHeadless,
        idempotencyKey: `crawler-job-${Date.now()}`,
      },
      {
        onSuccess: (newJob) => {
          setIsModalOpen(false);
          router.push(`/admin/crawler/${newJob.id}`);
        },
      }
    );
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-blue-50 text-[#0194F3]">
              <i className="fa-solid fa-cloud-arrow-down text-lg" />
            </span>
            <h1 className="text-2xl font-black tracking-tight text-slate-900">
              Thu thập dữ liệu địa điểm
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Điều phối cào Google Maps qua worker Windows, giám sát thời gian
            thực và duyệt ứng viên sạch.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setIsModalOpen(true)}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#0194F3] hover:bg-[#0185db] text-white text-sm font-semibold shadow-sm transition-all active:scale-95"
        >
          <i className="fa-solid fa-plus text-xs" />
          <span>Tạo yêu cầu cào mới</span>
        </button>
      </div>

      {/* Worker Status Card */}
      <div className="p-5 rounded-2xl bg-white border border-slate-200/80 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div
              className={`size-12 rounded-2xl flex items-center justify-center text-xl shrink-0 ${
                workerStatus?.state === "IDLE"
                  ? "bg-emerald-50 text-emerald-600 border border-emerald-200"
                  : workerStatus?.state === "BUSY"
                  ? "bg-amber-50 text-amber-600 border border-amber-200 animate-pulse"
                  : isBootingWorker
                  ? "bg-blue-50 text-[#0194F3] border border-blue-200"
                  : "bg-slate-100 text-slate-400 border border-slate-200"
              }`}
            >
              <i
                className={
                  isBootingWorker
                    ? "fa-solid fa-spinner fa-spin"
                    : "fa-solid fa-desktop"
                }
              />
            </div>

            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-slate-900 text-base">
                  Worker Máy trạm Windows (Brave)
                </h3>
                {isWorkerLoading ? (
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-500 border border-slate-200">
                    Đang kiểm tra...
                  </span>
                ) : workerStatus?.state === "IDLE" ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    Trực tuyến (Sẵn sàng)
                  </span>
                ) : workerStatus?.state === "BUSY" ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                    <span className="size-1.5 rounded-full bg-blue-500 animate-ping" />
                    Đang cào dữ liệu
                  </span>
                ) : isBootingWorker ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-[#0194F3] border border-blue-200">
                    <i className="fa-solid fa-spinner fa-spin text-[10px]" />
                    Đang khởi động...
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                    <span className="size-1.5 rounded-full bg-rose-500" />
                    Ngoại tuyến (Offline)
                  </span>
                )}
              </div>

              <div className="mt-1 flex items-center gap-3 text-xs text-slate-500 flex-wrap">
                {(workerStatus?.hostname || workerStatus?.workerId) && (
                  <span>
                    Worker:{" "}
                    <strong>
                      {workerStatus.hostname || workerStatus.workerId}
                    </strong>
                  </span>
                )}
                {workerStatus?.lastSeenAt && (
                  <span>
                    Tín hiệu cuối:{" "}
                    <strong>
                      {formatAdminDateTime(workerStatus.lastSeenAt)}
                    </strong>
                  </span>
                )}
                {workerStatus?.activeJobId && (
                  <Link
                    href={`/admin/crawler/${workerStatus.activeJobId}`}
                    className="text-[#0194F3] font-semibold hover:underline inline-flex items-center gap-1"
                  >
                    <span>Xem job đang chạy</span>
                    <i className="fa-solid fa-arrow-right text-[10px]" />
                  </Link>
                )}
              </div>
            </div>
          </div>

          {(!workerStatus || workerStatus.state === "OFFLINE") && (
            <div className="flex flex-col sm:items-end gap-2">
              <button
                type="button"
                onClick={handleStartWorker}
                disabled={startWorkerMutation.isPending || isBootingWorker}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-all active:scale-95 disabled:opacity-60"
              >
                {startWorkerMutation.isPending || isBootingWorker ? (
                  <>
                    <i className="fa-solid fa-spinner fa-spin" />
                    <span>Đang khởi động máy trạm...</span>
                  </>
                ) : (
                  <>
                    <i className="fa-solid fa-power-off" />
                    <span>Khởi động máy trạm</span>
                  </>
                )}
              </button>
              {workerStartError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 max-w-md flex items-start gap-2">
                  <i className="fa-solid fa-triangle-exclamation text-rose-600 mt-0.5 shrink-0" />
                  <span>{workerStartError}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {isBootingWorker && (
          <p role="status" className="mt-4 border-t border-slate-100 pt-4 text-sm text-slate-700">
            Đang chờ tín hiệu kết nối từ worker. Nếu backend đã deploy, hãy chạy
            <code className="mx-1 font-mono">npm run crawl:worker</code>
            trong thư mục backend trên máy Windows.
          </p>
        )}
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-3.5 rounded-2xl bg-white border border-slate-200/80 shadow-xs">
        <div className="flex items-center gap-3 w-full sm:w-auto flex-wrap">
          <Select
            value={selectedProvince}
            onValueChange={(val) => {
              setSelectedProvince(val || "ALL");
              setPage(1);
            }}
          >
            <SelectTrigger
              aria-label="Lọc theo tỉnh thành"
              className="h-10 min-w-[180px] px-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-white focus-visible:border-[#0194F3] focus-visible:ring-[#0194F3]/15 transition-colors cursor-pointer"
            >
              <SelectValue>
                {PROVINCE_FILTER_LABELS[selectedProvince] ?? "Tất cả tỉnh thành"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              align="start"
              alignItemWithTrigger={false}
              className="rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
            >
              <SelectItem value="ALL" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Tất cả tỉnh thành
              </SelectItem>
              <SelectItem value="DANANG" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Đà Nẵng
              </SelectItem>
              <SelectItem value="HCMC" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                TP. Hồ Chí Minh
              </SelectItem>
              <SelectItem value="LAMDONG" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Lâm Đồng (Đà Lạt)
              </SelectItem>
              <SelectItem value="ANGIANG" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                An Giang
              </SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={selectedStatus}
            onValueChange={(val) => {
              setSelectedStatus(val || "ALL");
              setPage(1);
            }}
          >
            <SelectTrigger
              aria-label="Lọc theo trạng thái"
              className="h-10 min-w-[170px] px-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-white focus-visible:border-[#0194F3] focus-visible:ring-[#0194F3]/15 transition-colors cursor-pointer"
            >
              <SelectValue>
                {JOB_STATUS_FILTER_LABELS[selectedStatus] ?? "Tất cả trạng thái"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              align="start"
              alignItemWithTrigger={false}
              className="rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
            >
              <SelectItem value="ALL" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Tất cả trạng thái
              </SelectItem>
              <SelectItem value="PENDING" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Đang chờ
              </SelectItem>
              <SelectItem value="RUNNING" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Đang cào
              </SelectItem>
              <SelectItem value="COMPLETED" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Hoàn tất
              </SelectItem>
              <SelectItem value="FAILED" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Thất bại
              </SelectItem>
              <SelectItem value="CANCELLED" className="rounded-lg text-xs font-medium py-2 px-2.5 cursor-pointer">
                Đã hủy
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="text-xs text-slate-500 font-medium self-end sm:self-auto">
          Tổng cộng: <strong>{jobsData?.meta?.total ?? 0}</strong> yêu cầu cào
        </div>
      </div>

      {/* Jobs Table */}
      <div className="rounded-2xl bg-white border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50/75 border-b border-slate-200/80 text-xs font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-5 py-3.5">Khu vực / Tỉnh</th>
                <th className="px-5 py-3.5">Trạng thái</th>
                <th className="px-5 py-3.5">Tiến trình cào</th>
                <th className="px-5 py-3.5">Duyệt & Nạp</th>
                <th className="px-5 py-3.5">Người tạo / Ngày</th>
                <th className="px-5 py-3.5 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isJobsLoading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-slate-400">
                    <i className="fa-solid fa-spinner fa-spin text-2xl mb-2 text-[#0194F3]" />
                    <p className="text-xs font-medium">Đang tải lịch sử cào dữ liệu...</p>
                  </td>
                </tr>
              ) : isJobsError ? (
                <tr><td colSpan={6} className="px-5 py-12 text-center text-rose-800" role="alert">
                  <p>Không tải được lịch sử cào dữ liệu.</p>
                  <button type="button" onClick={() => refetchJobs()} className="mt-2 underline">Thử lại</button>
                </td></tr>
              ) : !jobsData?.items || jobsData.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-slate-400">
                    <i className="fa-solid fa-inbox text-3xl mb-2 text-slate-300" />
                    <p className="text-xs font-medium">Chưa có yêu cầu cào dữ liệu nào.</p>
                  </td>
                </tr>
              ) : (
                jobsData.items.map((job) => {
                  const meta = STATUS_BADGE_META[job.status];
                  const progressPct =
                    job.targetTotal > 0
                      ? Math.min(
                          100,
                          Math.round((job.collectedCount / job.targetTotal) * 100)
                        )
                      : 0;

                  return (
                    <tr
                      key={job.id}
                      className="hover:bg-slate-50/75 transition-colors group"
                    >
                      <td className="px-5 py-4">
                        <div className="font-bold text-slate-900">
                          {job.areaName || job.province}
                        </div>
                        <div className="text-xs text-slate-500 font-mono">
                          ID: {job.id.slice(0, 8)}...
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${meta.bg} ${meta.text} ${meta.border}`}
                        >
                          <i className={meta.icon} />
                          <span>{meta.label}</span>
                        </span>
                      </td>

                      <td className="px-5 py-4 min-w-[180px]">
                        <div className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1">
                          <span>
                            {job.collectedCount} / {job.targetTotal}
                          </span>
                          <span className="text-slate-500">{progressPct}%</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              job.status === "COMPLETED"
                                ? "bg-emerald-500"
                                : job.status === "FAILED"
                                ? "bg-rose-500"
                                : "bg-[#0194F3]"
                            }`}
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <div className="text-xs space-y-0.5">
                          <div className="text-slate-600 font-medium">
                            Chờ duyệt:{" "}
                            <span className="font-bold text-amber-600">
                              {job.pendingReviewCount}
                            </span>
                          </div>
                          <div className="text-slate-600 font-medium">
                            Đã duyệt:{" "}
                            <span className="font-bold text-emerald-600">
                              {job.approvedCount}
                            </span>
                            {" • "}
                            Đã nạp:{" "}
                            <span className="font-bold text-blue-600">
                              {job.importedCount}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="px-5 py-4 text-xs">
                        <div className="font-semibold text-slate-800">
                          {job.creator?.fullName || "Quản trị viên"}
                        </div>
                        <div className="text-slate-500">
                          {formatAdminDateTime(job.createdAt)}
                        </div>
                      </td>

                      <td className="px-5 py-4 text-right">
                        <Link
                          href={`/admin/crawler/${job.id}`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 hover:border-slate-300 transition-all shadow-2xs"
                        >
                          <span>Xem chi tiết</span>
                          <i className="fa-solid fa-chevron-right text-[10px]" />
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {(jobsData?.meta?.totalPages ?? 1) > 1 && (
          <div className="px-5 py-3.5 border-t border-slate-100 flex items-center justify-between text-xs">
            <span className="text-slate-500 font-medium">
              Trang {jobsData?.meta?.page ?? page} / {jobsData?.meta?.totalPages ?? 1}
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
                disabled={page >= (jobsData?.meta?.totalPages ?? 1)}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 font-medium disabled:opacity-40 hover:bg-slate-50"
              >
                Sau
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal Tạo Yêu Cầu Cào Mới */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="size-9 rounded-xl bg-blue-50 text-[#0194F3] flex items-center justify-center">
                  <i className="fa-solid fa-satellite-dish" />
                </span>
                <h3 className="font-black text-slate-900 text-lg">
                  Tạo yêu cầu cào dữ liệu Google Maps
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="size-8 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 flex items-center justify-center transition-colors"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>

            <form onSubmit={handleCreateJob} className="space-y-4">
              {/* Tỉnh thành */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Tỉnh / Thành phố mục tiêu
                </label>
                <select
                  value={formProvince}
                  onChange={(e) => setFormProvince(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-800 bg-slate-50/50 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#0194F3]/20"
                >
                  <option value="DANANG">Đà Nẵng (Hải Châu, Sơn Trà...)</option>
                  <option value="HCMC">TP. Hồ Chí Minh (Quận 1, 3, 7...)</option>
                  <option value="LAMDONG">Lâm Đồng (Đà Lạt, Bảo Lộc...)</option>
                  <option value="ANGIANG">An Giang (Long Xuyên, Châu Đốc...)</option>
                </select>
              </div>

              {/* Phân loại chủ đề */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Chủ đề cào dữ liệu
                </label>
                <select
                  value={formTopic}
                  onChange={(e) => setFormTopic(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-800 bg-slate-50/50 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#0194F3]/20"
                >
                  <option value="ALL">Tất cả danh mục (Cân đối tự động theo tỷ lệ)</option>
                  <option value="FOOD">Quán ăn & Ẩm thực (FOOD)</option>
                  <option value="CAFE">Quán cafe & Trà sữa (CAFE)</option>
                  <option value="STAY">Khách sạn & Homestay (STAY)</option>
                  <option value="SIGHTSEEING">Điểm tham quan & Du lịch (SIGHTSEEING)</option>
                  <option value="NIGHTLIFE">Bar, Pub & Cuộc sống đêm (NIGHTLIFE)</option>
                  <option value="SHOPPING">Chợ & Trung tâm mua sắm (SHOPPING)</option>
                </select>
              </div>

              {/* Số lượng địa điểm */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Số lượng mục tiêu
                  </label>
                  <span className="text-xs text-slate-500 font-mono">
                    Tối đa 1.000 địa điểm
                  </span>
                </div>
                <input
                  type="number"
                  min={optionsData?.limits.minTotal}
                  max={optionsData?.limits.maxTotal}
                  value={formTargetTotal}
                  onChange={(e) => setFormTargetTotal(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-800 bg-slate-50/50 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#0194F3]/20"
                  required
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Worker sẽ áp dụng thuật toán cào bù tự động để đảm bảo đủ địa điểm sạch ảnh đạt chuẩn.
                </p>
              </div>

              {/* Từ khóa chỉ định (tùy chọn) */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-1.5">
                  Từ khóa tùy chọn (Tùy chọn)
                </label>
                <input
                  type="text"
                  placeholder="Ví dụ: Highlands Coffee, Phở Thìn..."
                  value={formCustomQuery}
                  onChange={(e) => setFormCustomQuery(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50/50 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-[#0194F3]/20"
                />
              </div>

              {/* Headless checkbox */}
              <div className="flex items-center gap-2.5 pt-1">
                <input
                  type="checkbox"
                  id="headless-toggle"
                  checked={formHeadless}
                  onChange={(e) => setFormHeadless(e.target.checked)}
                  className="size-4 rounded text-[#0194F3] border-slate-300 focus:ring-[#0194F3]"
                />
                <label
                  htmlFor="headless-toggle"
                  className="text-xs font-medium text-slate-700 select-none cursor-pointer"
                >
                  Chạy ngầm (Headless mode) — Không mở cửa sổ trình duyệt Brave
                </label>
              </div>

              {/* Buttons */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={createJobMutation.isPending}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0194F3] hover:bg-[#0185db] text-white text-sm font-semibold shadow-sm transition-all active:scale-95 disabled:opacity-50"
                >
                  {createJobMutation.isPending ? (
                    <>
                      <i className="fa-solid fa-spinner fa-spin" />
                      <span>Đang đưa vào queue...</span>
                    </>
                  ) : (
                    <>
                      <i className="fa-solid fa-play text-xs" />
                      <span>Bắt đầu thu thập</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
