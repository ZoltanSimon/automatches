// Server-rendered pager: same windowing as the client-side table pager (first, current ±1, last).
// `query` is the current filter state; every link keeps it and only swaps `page`.
export function buildPaginationLinks(currentPage, totalPages, { basePath, query = {}, pageParam = "page" } = {}) {
  if (totalPages <= 1) {
    return null;
  }

  const hrefFor = (page) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && String(value) !== "") {
        params.set(key, String(value));
      }
    }
    if (page > 1) {
      params.set(pageParam, String(page));
    }
    const search = params.toString();
    return search ? `${basePath}?${search}` : basePath;
  };

  const pages = [];
  if (totalPages <= 7) {
    for (let page = 1; page <= totalPages; page += 1) pages.push(page);
  } else {
    pages.push(1);
    const windowStart = Math.max(2, currentPage - 1);
    const windowEnd = Math.min(totalPages - 1, currentPage + 1);
    if (windowStart > 2) pages.push("ellipsis");
    for (let page = windowStart; page <= windowEnd; page += 1) pages.push(page);
    if (windowEnd < totalPages - 1) pages.push("ellipsis");
    pages.push(totalPages);
  }

  return {
    prev: currentPage > 1 ? hrefFor(currentPage - 1) : null,
    next: currentPage < totalPages ? hrefFor(currentPage + 1) : null,
    items: pages.map((page) => (page === "ellipsis"
      ? { ellipsis: true }
      : { page, href: hrefFor(page), current: page === currentPage })),
  };
}
