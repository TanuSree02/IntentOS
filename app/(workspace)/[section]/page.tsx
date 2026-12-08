import { notFound } from 'next/navigation'
import { sections } from '@/lib/navigation'

export function generateStaticParams() {
  return sections.filter(({ slug }) => slug).map(({ slug }) => ({ section: slug }))
}

export default async function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params
  const selected = sections.find(({ slug }) => slug && slug === section)
  if (!selected) notFound()
  return null
}
