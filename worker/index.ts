// Runs only for requests that match no file in dist/ AND are not page navigations
// (Cloudflare sends navigations to index.html via not_found_handling, and serves
// existing files without invoking this script). Answering those misses with a real
// 404 means a page still running an old build gets a clean failure for a deleted
// bundle, instead of index.html parsed as JavaScript (blank screen).
export default {
  fetch(): Response {
    return new Response('Not found', {
      status: 404,
      headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
    });
  },
};
