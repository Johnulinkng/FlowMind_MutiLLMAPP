#!/bin/bash
# Get the last 3 assistant messages to see the pattern
docker exec flowmind-mongodb mongosh 'mongodb://flowmind:Aa27666839@127.0.0.1:27017/flowmind_platform?authSource=admin' --quiet --eval '
const msgs = db.messages.find({role:"assistant"}).sort({createdAt:-1}).limit(3).toArray();
msgs.forEach((m, i) => {
  const c = m.content || "";
  const idx = c.indexOf("json:oa_options");
  print("=== Message " + i + " (len=" + c.length + ") ===");
  if (idx >= 0) {
    print("FOUND oa_options at idx " + idx);
  } else {
    print("NO oa_options block");
  }
  // Check for markdown text-based options
  const textOptions = c.indexOf("选项1") >= 0 || c.indexOf("选项2") >= 0 || c.indexOf("路线A") >= 0;
  print("Has text-based options: " + textOptions);
  print("---");
});
'
