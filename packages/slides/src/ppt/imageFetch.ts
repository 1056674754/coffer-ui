/**
 * 图片取回/图搜共享模块(幻灯片配图与背景面板共用)。
 * 内核导出 pptx 只内嵌 data:/blob: 图片(http URL 一律丢弃),因此所有
 * 图片来源(上传/图搜/生图引用)最终都要转成 data: URI 再进 deck 模型。
 */

const IMAGE_FETCH_TIMEOUT_MS = 20_000;
const IMAGE_MAX_BYTES = 6 * 1024 * 1024;

export const IMAGE_MAX_BYTES_LABEL = "6MB";

export type ImageSourceTask = {threadId: string; toolCallId: string; originalRunId?: string};
/** Private sources always pass the original task and current business ACL. */
export function resolveImageRef(ref: string, origin: string): { url: string; sameOrigin: boolean } {
 if (/^(?:\/api\/storage\/objects\/[A-Za-z0-9_-]+|drive:[1-9][0-9]*|source:[a-fA-F0-9-]{36})$/.test(ref))
  return {url: `${origin}/api/ai/ppt-source-images`, sameOrigin: true};
 if (/^https:\/\//i.test(ref)) {
  const parsed = new URL(ref);
  if (parsed.origin === origin || parsed.username || parsed.password || /^(localhost|127\.|\[::1\])/.test(parsed.hostname)) throw new Error("图片来源地址无效");
  return {url: ref,sameOrigin:false};
 }
 throw new Error("图片来源必须是授权的会话、云盘、笔记本或公开 HTTPS 素材");
}

export async function fetchImageAsDataUri(ref: string, task?: ImageSourceTask): Promise<string> {
	const { url, sameOrigin } = resolveImageRef(ref, window.location.origin);
	const ctrl = new AbortController();
	const timer = window.setTimeout(() => ctrl.abort(), IMAGE_FETCH_TIMEOUT_MS);
	try {
		const headers: Record<string, string> = {};
		const token = window.localStorage.getItem("token") ?? "";
		if (sameOrigin && token) headers.token = token;
		if (sameOrigin && (!task?.threadId || !task.originalRunId || !task.toolCallId)) throw new Error("私有图片读取缺少原任务信息");
        if (sameOrigin) headers["Content-Type"] = "application/json";
        const resp = await fetch(url, { signal: ctrl.signal, headers, credentials: "omit",
            ...(sameOrigin ? {method: "POST", body: JSON.stringify({...task, ref})} : {}) });
		if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
		const blob = await resp.blob();
        if (!/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) throw new Error("素材不是支持的图片类型");
		if (blob.size > IMAGE_MAX_BYTES) throw new Error(`图片 ${(blob.size / 1048576).toFixed(1)}MB 超过 6MB 上限`);
		return await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(new Error("图片字节读取失败"));
			reader.readAsDataURL(blob);
		});
	} finally {
		window.clearTimeout(timer);
	}
}

/** 本地文件(上传)→ data: URI。 */
export function fileToDataUri(file: File): Promise<string> {
	if (file.size > IMAGE_MAX_BYTES) {
		return Promise.reject(new Error(`图片 ${(file.size / 1048576).toFixed(1)}MB 超过 6MB 上限`));
	}
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(new Error("图片字节读取失败"));
		reader.readAsDataURL(file);
	});
}

/**
 * 图搜:浏览器直连 Openverse(免 key;生产容器无外网出网,服务端代理不通)。
 * 图床 CORS 参差不齐,字节取回走四级降级:原图直连 → wsrv.nl 代理(恒有
 * CORS *)→ 缩略图 → 缩略图代理。开放版权(CC)——attribution 随返回。
 */
export async function searchImageAsDataUri(query: string): Promise<{ dataUri: string; provider: string }> {
	const ctrl = new AbortController();
	// 搜索路径含多级降级(直连→wsrv 代理→缩略图→缩略图代理),wsrv 需服务端抓
	// 原图较慢,总闸放宽到 60s;单次请求另有各自超时
	const timer = window.setTimeout(() => ctrl.abort(), 60_000);
	try {
		const api = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=6`;
		const resp = await fetch(api, { signal: ctrl.signal });
		if (!resp.ok) throw new Error(`Openverse HTTP ${resp.status}`);
		const results = ((await resp.json()).results ?? []) as Array<{ url?: string; thumbnail?: string; license?: string; creator?: string }>;
		const candidates = results.filter((r) => r.url || r.thumbnail);
		if (candidates.length === 0) throw new Error("无结果");
		let lastError = "无可用结果";
		for (const r of candidates) {
			for (const candidate of [r.url, r.thumbnail]) {
				if (!candidate) continue;
				const attempts = [
					candidate,
					`https://wsrv.nl/?url=${encodeURIComponent(candidate)}&w=1280`,
				];
				for (const attempt of attempts) {
					try {
						return { dataUri: await fetchImageAsDataUri(attempt), provider: `openverse(${r.license ?? "cc"})` };
					} catch (e) {
						lastError = e instanceof Error ? e.message : String(e);
					}
				}
			}
		}
		throw new Error(lastError);
	} finally {
		window.clearTimeout(timer);
	}
}
