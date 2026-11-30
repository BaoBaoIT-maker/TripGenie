export interface SuperCategory {
  id: string;
  label: string;
  slugs: string[];
  count?: number;
}

export const SUPER_CATEGORIES: SuperCategory[] = [
  {
    id: "all",
    label: "Tất cả",
    slugs: [],
  },
  {
    id: "luu-tru",
    label: "Lưu trú & Nghỉ dưỡng",
    slugs: ["khach-san", "homestay"],
  },
  {
    id: "am-thuc",
    label: "Ẩm thực & Quán ăn",
    slugs: ["nha-hang", "an-vat-via-he"],
  },
  {
    id: "ca-phe",
    label: "Cà phê & Tráng miệng",
    slugs: ["ca-phe"],
  },
  {
    id: "tham-quan",
    label: "Tham quan & Di tích",
    slugs: ["diem-tham-quan", "di-tich-lich-su", "thien-nhien"],
  },
  {
    id: "giai-tri",
    label: "Vui chơi & Về đêm",
    slugs: ["bar-pub", "vui-choi"],
  },
  {
    id: "mua-sam",
    label: "Chợ & Mua sắm",
    slugs: ["cho-sieu-thi"],
  },
];
