
const SOURCES = "https://archive.org/advancedsearch.php";

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ status: "ok" });
    }

    if (url.pathname === "/manifest.json") {
      return Response.json({
        id: "independent-bitchord-gateway",
        name: "Independent Music Gateway",
        description: "Openly licensed music from Internet Archive",
        version: "1.0.0",
        types: ["music"],
        endpoints: {
          search: "/search?q={query}"
        }
      });
    }

    if (url.pathname === "/search") {
      const query = url.searchParams.get("q") || "";

      if (!query.trim()) {
        return Response.json({ results: [] });
      }

      const params = new URLSearchParams({
        q: `(${query}) AND mediatype:audio`,
        fl: ["identifier", "title", "creator", "licenseurl"].join(","),
        rows: "20",
        output: "json"
      });

      try {
        const response = await fetch(`${SOURCES}?${params}`);
        if (!response.ok) {
          return Response.json({ error: "Search unavailable" }, { status: 502 });
        }

        const data = await response.json();

        const results = (data.response?.docs || []).map(item => ({
          id: item.identifier,
          title: item.title || item.identifier,
          artist: item.creator || "Unknown artist",
          url: `https://archive.org/details/${encodeURIComponent(item.identifier)}`
        }));

        return Response.json({ results });
      } catch {
        return Response.json({ error: "Search failed" }, { status: 502 });
      }
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }
};
