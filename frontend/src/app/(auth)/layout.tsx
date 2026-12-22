import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Xác thực tài khoản | TripGenie',
  description: 'Đăng nhập, đăng ký và quản lý bảo mật tài khoản TripGenie',
  robots: {
    index: false,
    follow: false,
  },
};

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
