const fs = require('fs');
async function reset() {
    let r1 = await fetch("http://127.0.0.1:6333/collections/cases_collection", { method: "DELETE" });
    console.log(await r1.text());
    let r2 = await fetch("http://127.0.0.1:6333/collections/cases_collection", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vectors: { size: 1536, distance: "Cosine" } })
    });
    console.log(await r2.text());
}
reset().catch(console.error);
