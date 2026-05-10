#!/bin/bash
docker exec flowmind-mongodb mongosh 'mongodb://flowmind:Aa27666839@127.0.0.1:27017/flowmind_platform?authSource=admin' --quiet --eval '
const msgs = db.messages.find({role:"assistant"}).sort({createdAt:-1}).limit(1).toArray();
msgs.forEach(m => {
  const c = m.content || "";
  const idx = c.indexOf("json:oa_options");
  if (idx >= 0) {
    print("FOUND oa_options block at index " + idx);
    print("SNIPPET: " + c.substring(Math.max(0,idx-30), idx+300));
  } else {
    print("NOT FOUND oa_options in latest assistant message");
    print("LAST 500 chars: " + c.substring(c.length - 500));
  }
});
'
