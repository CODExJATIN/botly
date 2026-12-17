import Link from "next/link";
import { useParams } from "next/navigation";

const docs = [
  { slug: "api-reference", title: "API Reference" },
  { slug: 'getting-started', title: 'Getting Started' },
  { slug: 'integration-guide', title: 'Integration Guide' },
  { slug: 'what-botly-do', title: 'What Botly Do' },
  { slug: 'sample-react-app', title: 'Sample React App' },
  { slug: 'sample-node-express-app', title: 'Sample Node Express App' },
];

export default function DocsSidebar() {
  const { slug } = useParams();
  return (
    <aside className="w-64 p-6 border-r border-gray-700 bg-[#111] min-h-screen text-sm text-gray-300">
      <h2 className="text-lg font-semibold mb-4 text-white">📚 Botly Docs</h2>
      <nav className="space-y-2">
        {docs.map(doc => (
          <Link
            key={doc.slug}
            href={`/docs/${doc.slug}`}
            className={
              `block px-3 py-2 rounded-md ${
                slug === doc.slug ? 'bg-gray-800 text-white' : 'hover:bg-gray-800'
              }`
            }
          >
            {doc.title}
          </Link>
        ))}
      </nav>
    </aside>
  );
}
