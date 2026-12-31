import { getStore } from "@netlify/blobs";
const PART = 3 * 1024 * 1024;
const MAX = 100 * 1024 * 1024;
export const config = { path: "/api/*" };

export default async (req) => {
  const store = getStore({ name: "music", consistency: "strong" });
  const url = new URL(req.url);
  const action = url.pathname.split("/").pop();
  const id = url.searchParams.get("id") || "";
  const validId = /^[0-9a-f-]{36}$/.test(id);

  if (req.method === "GET" && action === "list") {
    const { blobs } = await store.list({ prefix: "meta/" });
    const songs = await Promise.all(blobs.map(async b => {
      const s = await store.get(b.key, { type: "json" });
      return s && { ...s, luot: (await store.get("luot/" + s.id, { type: "json" }))?.n || 0 };
    }));
    return Response.json(songs.filter(Boolean).sort((a, b) => b.time - a.time));
  }

  if (req.method === "GET" && action === "song" && validId) {
    const song = await store.get("meta/" + id, { type: "json" });
    if (!song) return new Response("Không tìm thấy", { status: 404 });
    let start = 0, end = song.size - 1, status = 200;
    const headers = { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes" };
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
    if (range) {
      if (range[1]) { start = +range[1]; if (range[2]) end = Math.min(+range[2], end); }
      else start = Math.max(song.size - +range[2], 0);
      if (start > end) return new Response(null, { status: 416 });
      end = Math.min(end, start + PART - 1);
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${song.size}`;
    }
    headers["Content-Length"] = String(end - start + 1);
    if (url.searchParams.has("download"))
      headers["Content-Disposition"] = "attachment; filename*=UTF-8''" + encodeURIComponent(song.name);
    let i = Math.floor(start / PART);
    const body = new ReadableStream({
      async pull(c) {
        if (i > Math.floor(end / PART)) return c.close();
        const data = new Uint8Array(await store.get(`part/${id}/${i}`, { type: "arrayBuffer" }));
        const base = i * PART;
        c.enqueue(data.subarray(Math.max(start - base, 0), Math.min(end - base + 1, data.length)));
        i++;
      }
    });
    return new Response(body, { status, headers });
  }

  // Đếm lượt nghe: ai nghe cũng được tính, không cần mật khẩu
  if (req.method === "POST" && action === "nghe" && validId) {
    if (!(await store.get("meta/" + id))) return new Response("Không tìm thấy", { status: 404 });
    const n = ((await store.get("luot/" + id, { type: "json" }))?.n || 0) + 1;
    await store.setJSON("luot/" + id, { n });
    return Response.json({ n });
  }

  if (req.method === "POST" && validId) {
    const password = process.env.UPLOAD_PASSWORD;
    if (!password) return new Response("Chưa cài UPLOAD_PASSWORD trên Netlify.", { status: 500 });
    if (req.headers.get("x-password") !== encodeURIComponent(password))
      return new Response("Mật khẩu tải lên không đúng.", { status: 401 });
    if (action === "delete") {
      // Xoá tên bài trước để bài biến khỏi danh sách, rồi xoá các phần của file
      await store.delete("meta/" + id);
      await store.delete("luot/" + id);
      const { blobs } = await store.list({ prefix: `part/${id}/` });
      await Promise.all(blobs.map(b => store.delete(b.key)));
      return new Response("ok");
    }
    if (await store.get("meta/" + id)) return new Response("Bài đã tồn tại.", { status: 409 });

    if (action === "part") {
      const n = Number(url.searchParams.get("n"));
      const data = await req.arrayBuffer();
      if (!Number.isInteger(n) || n < 0 || n >= Math.ceil(MAX / PART) || data.byteLength > PART)
        return new Response("Tệp không hợp lệ.", { status: 400 });
      await store.set(`part/${id}/${n}`, data);
      return new Response("ok");
    }
    if (action === "finish") {
      const { name, size } = await req.json();
      if (!name || !(size > 0 && size <= MAX))
        return new Response("Tệp không hợp lệ.", { status: 400 });
      await store.setJSON("meta/" + id, { id, name: String(name).slice(0, 200), size, time: Date.now() });
      return new Response("ok");
    }
  }
  return new Response
("Không tìm thấy", { status: 404 });
};
