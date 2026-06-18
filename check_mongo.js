const translations = db.translations.find().sort({updatedAt: -1}).limit(1).toArray();
if (translations.length > 0) {
    const t = translations[0];
    print("Translation ID: " + t._id);
    print("Translation keys: " + Object.keys(t).join(", "));
    const vfs = t.vfsFiles || {};
    print("VFS Files: " + Object.keys(vfs).join(", "));
    
    const draftSegsStr = vfs["draft_segments.json"];
    if (draftSegsStr) {
        const draftSegs = JSON.parse(draftSegsStr);
        const keys = Object.keys(draftSegs);
        print("Draft segments count: " + keys.length);
        const failedKeys = keys.filter(k => draftSegs[k] && draftSegs[k].status === "failed");
        print("Failed keys count: " + failedKeys.length);
        
        const segmentsStr = vfs["segments.json"];
        if (segmentsStr) {
            const segs = JSON.parse(segmentsStr);
            const segMap = {};
            segs.forEach(x => { segMap[x.id] = x; });
            failedKeys.slice(0, 5).forEach(k => {
                print("--- FAILED SEGMENT: " + k + " ---");
                print("Source: " + (segMap[k] ? segMap[k].source : "not found"));
                print("Target: " + JSON.stringify(draftSegs[k]));
            });
        }
    }
} else {
    print("No translations found");
}
quit();
