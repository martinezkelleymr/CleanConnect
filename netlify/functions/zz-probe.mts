export default async (req: Request) => new Response(JSON.stringify({ fn: "zz-probe", path: new URL(req.url).pathname }), { headers: { "content-type": "application/json" } });
export const config = { path: "/api/probe/:action" };
