import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const publicDirectory = path.resolve(fileURLToPath(new URL("../public/", import.meta.url)));
const mimeTypes = new Map([
    [".css", "text/css; charset=utf-8"],
    [".html", "text/html; charset=utf-8"],
    [".js", "text/javascript; charset=utf-8"],
    [".json", "application/json; charset=utf-8"],
    [".map", "application/json; charset=utf-8"],
    [".png", "image/png"],
    [".svg", "image/svg+xml"],
    [".txt", "text/plain; charset=utf-8"],
    [".webmanifest", "application/manifest+json"],
]);

const securityHeaders = {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
};

export function resolvePort(rawPort, fallback = 3000) {
    if (rawPort === undefined || rawPort === null || String(rawPort).trim() === "") return fallback;
    const parsed = Number.parseInt(String(rawPort), 10);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) return fallback;
    return parsed;
}

async function serveRequest(request, response) {
    const method = request.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
        response.writeHead(405, {
            ...securityHeaders,
            Allow: "GET, HEAD",
            "Content-Type": "text/plain; charset=utf-8",
        }).end("Method not allowed");
        return;
    }

    let decodedPath;
    try {
        const rawTarget = (request.url ?? "/").split(/[?#]/, 1)[0] || "/";
        decodedPath = decodeURIComponent(rawTarget === "/" ? "/index.html" : rawTarget);
    } catch {
        response.writeHead(400, {
            ...securityHeaders,
            "Content-Type": "text/plain; charset=utf-8",
        }).end(method === "HEAD" ? undefined : "Bad request");
        return;
    }

    if (decodedPath.includes("\0")) {
        response.writeHead(400, {
            ...securityHeaders,
            "Content-Type": "text/plain; charset=utf-8",
        }).end(method === "HEAD" ? undefined : "Bad request");
        return;
    }

    const filePath = path.resolve(publicDirectory, `.${decodedPath}`);
    if (!filePath.startsWith(publicDirectory + path.sep)) {
        response.writeHead(403, {
            ...securityHeaders,
            "Content-Type": "text/plain; charset=utf-8",
        }).end(method === "HEAD" ? undefined : "Forbidden");
        return;
    }

    try {
        const fileStat = await stat(filePath);
        if (!fileStat.isFile()) throw new Error("Not a file");

        const headers = {
            ...securityHeaders,
            "Content-Type": mimeTypes.get(path.extname(filePath)) ?? "application/octet-stream",
            "Content-Length": String(fileStat.size),
        };
        response.writeHead(200, headers);
        if (method === "HEAD") {
            response.end();
            return;
        }

        const stream = createReadStream(filePath);
        stream.on("error", () => {
            if (!response.headersSent) {
                response.writeHead(500, {
                    ...securityHeaders,
                    "Content-Type": "text/plain; charset=utf-8",
                }).end("Internal server error");
            } else {
                response.destroy();
            }
        });
        stream.pipe(response);
    } catch {
        response.writeHead(404, {
            ...securityHeaders,
            "Content-Type": "text/plain; charset=utf-8",
        }).end(method === "HEAD" ? undefined : "Not found");
    }
}

export function startTracker(port = 3000, onListening) {
    const validatedPort = resolvePort(port, 3000);
    return createServer(serveRequest).listen(validatedPort, "127.0.0.1", onListening);
}

if (typeof process !== "undefined" && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const port = resolvePort(process.env.FITNESS_TRACKER_PORT ?? process.env.PORT, 3000);
    const server = startTracker(port, () => {
        const address = server.address();
        const actualPort = typeof address === "object" && address ? address.port : port;
        console.log(`Fitness Tracker is running at http://localhost:${actualPort}`);
    });
}
