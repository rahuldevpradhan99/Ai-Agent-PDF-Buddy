import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DocVault — Private, Grounded Document Intelligence',
  description:
    'Upload private PDFs, tables, contracts, and manuals. Ask plain-language questions and inspect verifiable citations from active document versions only.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-stone-50 text-slate-900 font-sans">
        {children}
      </body>
    </html>
  );
}
