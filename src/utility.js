export class Utility {
    /** @type {Record<string, Promise<void>>} */
    static locks = {};

    /** @type {Record<string, {running: number, waiting: (() => void)[]}>} */
    static queues = {};

    /**
     * @param {number} duration
     * @param {Cut[]} cuts
     */
    static getDuration(duration, cuts) {
        return duration - cuts.reduce((total, [start, end]) => total + end - start, 0);
    }

    /**
     * @param {Cut[]} cuts
     * @returns {Cut[]}
     */
    static mergeCuts(cuts) {
        var merged = [];
        for (var [start, end] of cuts.toSorted((first, second) => first[0] - second[0])) {
            var last = merged[merged.length - 1];
            if (last && start <= last[1]) last[1] = Math.max(last[1], end);
            else merged.push([start, end]);
        }
        return merged;
    }

    /**
     * @param {Cut[]} cuts merged cuts
     * @param {number} duration
     * @returns {[number, number | null][]} parts to keep, null end means the end of the file
     */
    static getKept(cuts, duration) {
        var kept = [];
        var position = 0;
        for (var [start, end] of cuts) {
            if (start > position) kept.push([position, start]);
            position = end;
        }
        if (position < duration) kept.push([position, null]);
        return kept;
    }

    /**
     * @param {number} bytes
     */
    static getSizeString(bytes) {
        var units = ["B", "KB", "MB", "GB", "TB"];
        var index = 0;
        while (bytes >= 1024 && index < units.length - 1) {
            bytes /= 1024;
            index++;
        }
        return index ? `${bytes.toFixed(1)} ${units[index]}` : `${bytes} B`;
    }

    /**
     * @param {{name: string, size: number, count: number}[]} groups
     * @param {number} free
     * @param {number} limit
     */
    static getStorageText(groups, free, limit) {
        var total = groups.reduce((sum, group) => sum + group.size, 0);
        var audio = groups.filter(group => group.audio).reduce((sum, group) => sum + group.size, 0);
        var lines = [`Used: \`${this.getSizeString(total)}\``, `Free on disk: \`${this.getSizeString(free)}\``, `Cached audio: \`${this.getSizeString(audio)}${limit == Infinity ? ", no limit" : ` of ${this.getSizeString(limit)} limit`}\``, ""];
        for (var group of groups.filter(group => group.count).sort((first, second) => second.size - first.size)) {
            lines.push(`${group.name}: \`${this.getSizeString(group.size)}, ${Math.round(group.size / (total || 1) * 100)}%, ${group.count} files\``);
        }
        return lines.join("\n");
    }

    /**
     * @param {string} text
     * @returns {{performer: string, title: string}} the text is split on the first hyphen
     */
    static parseEdit(text) {
        var index = text.indexOf("-");
        if (index < 0) return {performer: "", title: text.trim()};
        return {performer: text.slice(0, index).trim(), title: text.slice(index + 1).trim()};
    }

    /**
     * @param {string} text
     * @param {number} duration
     * @returns {{cuts?: Cut[], error?: string}}
     */
    static parseCuts(text, duration) {
        var cuts = [];
        for (var part of text.split(/[\n,;]+/)) {
            part = part.trim();
            if (!part) continue;
            var sides = part.split("-").map(side => side.trim().toLowerCase());
            if (sides.length != 2 || !sides[0] && !sides[1]) return {error: `Incorrect format: ${part}`};
            var start = !sides[0] || sides[0] == "start" ? 0 : this.parseTimecode(sides[0]);
            var end = !sides[1] || sides[1] == "end" ? duration : this.parseTimecode(sides[1]);
            if (start == null || end == null) return {error: `Incorrect format: ${part}`};
            if (start >= duration) return {error: `Beyond the duration ${this.getDurationString(duration)}: ${part}`};
            end = Math.min(end, duration);
            if (start >= end) return {error: `Start must be before end: ${part}`};
            cuts.push([start, end]);
        }
        return cuts.length ? {cuts: cuts} : {error: "Incorrect format"};
    }

    /**
     * @param {number} duration
     */
    static getDurationString(duration) {
        var hours = Math.floor(duration / 3600);
        var mins = Math.floor(duration % 3600 / 60);
        var secs = Math.floor(duration % 60);
        var time = `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
        return hours ? `${hours}:${time}` : time;
    }

    /**
     * @param {Context} ctx
     * @returns {string[]}
     */
    static getUrls(ctx) {
        return this.getEntityUrls(ctx).filter(url => this.getIdFromUrl(url));
    }

    /**
     * @param {Context} ctx
     * @returns {string[]}
     */
    static getEntityUrls(ctx) {
        return (ctx.message.entities ?? []).filter(entity => entity.type == "url").map(entity => ctx.message.text.slice(entity.offset, entity.offset + entity.length));
    }

    /**
     * @param {string} url
     * @returns {{host: string, path: string, params: URLSearchParams} | null}
     */
    static parseUrl(url) {
        try {
            var parsed = new URL(url.includes("://") ? url : `https://${url}`);
        }
        catch {
            return null;
        }
        return {host: parsed.hostname.replace(/^(www|m|music)\./, ""), path: parsed.pathname, params: parsed.searchParams};
    }

    /**
     * @param {Context} ctx
     * @returns {string[]}
     */
    static getPlaylistUrls(ctx) {
        var ids = this.getEntityUrls(ctx).map(url => this.getListFromUrl(url)).filter(id => id);
        return [...new Set(ids)].map(id => `https://www.youtube.com/playlist?list=${id}`);
    }

    /**
     * @param {string} url
     * @returns {string | null}
     */
    static getListFromUrl(url) {
        var parsed = this.parseUrl(url);
        var id = parsed?.host == "youtube.com" && parsed.path == "/playlist" ? parsed.params.get("list") : null;
        return id && /^[A-Za-z0-9_-]{10,64}$/.test(id) ? id : null;
    }

    /**
     * @param {string} url
     * @returns {string | null}
     */
    static getIdFromUrl(url) {
        var parsed = this.parseUrl(url);
        if (!parsed) return null;
        var id = null;
        if (parsed.host == "youtu.be") id = parsed.path.split("/")[1];
        else if (parsed.host == "youtube.com") id = parsed.path == "/watch" ? parsed.params.get("v") : parsed.path.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1];
        return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }

    /**
     * @param {string} text
     * @returns {number | null}
     */
    static parseTimecode(text) {
        text = text.trim();
        if (!/^\d+(:[0-5]?\d){0,2}$/.test(text)) return null;
        return text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
    }

    /**
     * @param {string} text
     * @returns {number}
     */
    static parseClock(text) {
        var match = text?.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
        return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
    }

    /**
     * @param {number} timestamp in seconds, yt-dlp rounds the relative time of YouTube to the nearest unit
     * @returns {string} how long ago, like "3 years ago", empty for a future time
     */
    static getAgeString(timestamp) {
        var seconds = Date.now() / 1000 - timestamp;
        if (seconds < 0) return "";
        var days = Math.floor((seconds + 43200) / 86400);
        var months = Math.round(days / 30.4375);
        var parts = seconds < 3600 ? [[Math.floor((seconds + 30) / 60), "minute"]] : seconds < 84600 ? [[Math.floor((seconds + 1800) / 3600), "hour"]] : [[Math.floor(months / 12), "year"], [days >= 30 ? months : 0, "month"], [Math.floor(days / 7), "week"], [days, "day"]];
        var part = parts.find(item => item[0] >= 1);
        if (!part) return "just now";
        return `${part[0]} ${part[1]}${part[0] > 1 ? "s" : ""} ago`;
    }

    /**
     * @param {number | null} views
     */
    static getViewsString(views) {
        return views == null ? "" : new Intl.NumberFormat("en", {notation: "compact", maximumFractionDigits: 1}).format(views);
    }

    /**
     * @param {{file_name?: string, mime_type?: string}} document
     */
    static isAudioDocument(document) {
        return /^audio\//i.test(document.mime_type ?? "") || /\.(mp3|m4a|flac|ogg|oga|opus|wav|aac|wma|aiff?)$/i.test(document.file_name ?? "");
    }

    /**
     * @param {string} text
     * @returns {string | null}
     */
    static parseCookies(text) {
        var lines = [];
        for (var line of text.split(/\r?\n/)) {
            var fields = line.replace(/^#HttpOnly_/, "").split("\t");
            if (fields.length != 7 || !/^(-?\d+(\.\d+)?)?$/.test(fields[4])) continue;
            if (/^(.+\.)?(youtube|google)\.com$/.test(fields[0].replace(/^\./, "").toLowerCase())) lines.push(line);
        }
        return lines.length ? `# Netscape HTTP Cookie File\n${lines.join("\n")}\n` : null;
    }

    /**
     * @param {string} cookies result of parseCookies
     * @returns {boolean} true if the YouTube sign-in cookies are present
     */
    static hasLogin(cookies) {
        var names = new Set(cookies.split("\n").map(line => line.replace(/^#HttpOnly_/, "").split("\t")).filter(fields => fields.length == 7 && /^(.+\.)?youtube\.com$/.test(fields[0].replace(/^\./, "").toLowerCase())).map(fields => fields[5]));
        return names.has("LOGIN_INFO") && ["SAPISID", "__Secure-1PAPISID", "__Secure-3PAPISID"].some(name => names.has(name));
    }

    /**
     * @param {string} key
     * @param {() => Promise<void>} task
     */
    static async lock(key, task) {
        var current = (this.locks[key] ?? Promise.resolve()).catch(() => {}).then(task);
        this.locks[key] = current;
        try {
            await current;
        }
        finally {
            if (this.locks[key] == current) delete this.locks[key];
        }
    }

    /**
     * @param {string} name
     * @param {number} max
     * @param {() => Promise<any>} task
     */
    /**
     * @template T
     * @param {Promise<T>} promise
     * @param {AbortSignal} [signal]
     * @returns {Promise<T>} rejects as soon as the signal aborts, the work itself is not stopped
     */
    static abortable(promise, signal) {
        if (!signal) return promise;
        return new Promise((resolve, reject) => {
            if (signal.aborted) return reject(signal.reason);
            var onAbort = () => reject(signal.reason);
            signal.addEventListener("abort", onAbort, {once: true});
            promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
        })
    }

    static async queue(name, max, task) {
        var queue = this.queues[name] ??= {running: 0, waiting: []};
        if (queue.running >= max) await new Promise(resolve => queue.waiting.push(resolve));
        else queue.running++;
        try {
            return await task();
        }
        finally {
            var next = queue.waiting.shift();
            if (next) next();
            else queue.running--;
        }
    }

    /**
     * @param {Promise<any>} promise
     * @param {number} ms
     * @param {string} message
     */
    static async timeout(promise, ms, message) {
        var timer;
        try {
            return await Promise.race([promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]);
        }
        finally {
            clearTimeout(timer);
        }
    }

    /**
     * @param {string | null} text
     */
    static escapeCode(text) {
        return text?.replaceAll("\\", "\\\\").replaceAll("`", "\\`") ?? null;
    }

    /**
     * @param {string} text
     */
    static escapeText(text) {
        return text.replace(/[\\_*\[\]()~`>#+\-=|{}.!]/g, "\\$&");
    }

    /**
     * @param {string} text
     */
    static escapeMarkdown(text) {
        return text.replace(/[\\[\]()~>#+\-=|{}.!]/g, "\\$&");
    }

    /**
     * @param {string} name
     */
    static getFileName(name) {
        var cleaned = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "").slice(0, 100).replace(/[. ]+$/, "");
        if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned)) cleaned = `_${cleaned}`;
        return cleaned || "audio";
    }
}
