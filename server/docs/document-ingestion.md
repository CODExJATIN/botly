# Document and website ingestion

Set `INGESTION_DOCUMENTS_ENABLED=true` on the API with Phase 3 ingestion enabled. The default is false. The owner dashboard accepts text PDFs, DOCX, and explicit HTTPS pages or sitemap URL sets. The worker publishes the result only after indexing and verification. Turning off the flag stops new admissions and retains previously published versions.

The worker image includes Poppler. PDF extraction has a 120-page, 2 MiB output and 12-second budget. Encrypted and image-only files require an alternate supported format. DOCX extraction reads the main document XML and bounds entry count, expanded archive size, extracted XML and parsing duration. It preserves paragraph headings and table column labels.

Website imports accept public HTTPS hostnames on the default port, without credentials or query parameters. Resolve addresses and reject nonpublic results before connecting to a pinned address. Recheck redirects and keep them on the original HTTPS origin. Crawl at most eight pages from an explicit URL set, with an 18-second overall deadline, three redirects per request and a 512 KiB response cap. Check robots rules before fetching content. Sitemap indexes, login-protected websites and JavaScript rendering are outside this release.

The Playground and widget show page labels for PDF evidence and eligible links for website sources. The API does not expose upload paths. Source deletion, verification, replacement and rollback use the existing Phase 3 workflow.
