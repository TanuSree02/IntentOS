import type { Metadata } from 'next'
import '@xyflow/react/dist/style.css'
import './globals.css'

export const metadata: Metadata = {
  title: { default: 'IntentOS', template: '%s · IntentOS' },
  description: "Don't navigate the web. Command it.",
  icons: { icon: "/icon.svg", apple: "/apple-icon.png" },
}

export default function RootLayout({ children }: Readonly<{children: React.ReactNode}>) {
  return <html lang="en"><body>{children}</body></html>
}
