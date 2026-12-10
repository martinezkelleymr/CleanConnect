export default async (req: Request) => new Response(JSON.stringify({ fn: "zz-flat", path: new URL(req.url).pathname }), { headers: { "content-type": "application/json" } });
