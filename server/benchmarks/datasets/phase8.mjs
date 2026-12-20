import { crc32 } from "node:zlib";

export function pdfFixture() {
  const pages = ["F301 uses the inlet check valve.", "F302 is cleared at the outlet panel."];
  const records = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    ...pages.flatMap((text, i) => {
      const stream = "BT /F1 12 Tf 50 700 Td (" + text + ") Tj ET";
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents ${4 + i * 2} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let text = "%PDF-1.4\n";
  const positions = [];
  for (const [index, record] of records.entries()) {
    positions.push(text.length);
    text += `${index + 1} 0 obj\n${record}\nendobj\n`;
  }
  const xref = text.length;
  text += `xref\n0 ${positions.length + 1}\n0000000000 65535 f \n`;
  for (const position of positions) text += position.toString().padStart(10, "0") + " 00000 n \n";
  return Buffer.from(text + `trailer\n<< /Size ${positions.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export function docxFixture(xml = `<w:document xmlns:w="${namespace}"><w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Pressure checks</w:t></w:r></w:p>
  <w:p><w:r><w:t>D801 identifies the upstream seal.</w:t></w:r></w:p>
  <w:tbl>
  <w:tr><w:tc><w:p><w:r><w:t>Code</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Action</w:t></w:r></w:p></w:tc></w:tr>
  <w:tr><w:tc><w:p><w:r><w:t>D802</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Close the south valve.</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl></w:body></w:document>`) {
  const name = Buffer.from("word/document.xml");
  const data = Buffer.from(xml);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const directory = Buffer.alloc(46);
  directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
  directory.writeUInt32LE(crc32(data), 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24);
  directory.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + name.length, 12); end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, directory, name, end]);
}
export async function fixtureFetch(url) {
  const html = "<title>Botly pump manual</title><nav>Ignore navigation</nav><main><h1>Startup</h1><p>W901 identifies the pump controller.</p><script>do not index</script></main>";
  if (url.pathname === "/robots.txt") return { status: 200, mime: "text/plain", body: "User-agent: *\nDisallow: /private\n" };
  if (url.pathname === "/sitemap.xml") return { status: 200, mime: "application/xml", body: "<urlset><url><loc>https://manual.demo.org/startup</loc></url></urlset>" };
  if (url.pathname === "/startup") return { status: 200, mime: "text/html", body: html };
  return { status: 404, mime: "text/plain", body: "" };
}
