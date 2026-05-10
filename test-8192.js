const fetch = require('node-fetch');

(async () => {
    try {
        const response = await fetch('http://127.0.0.1:4000/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer sk-hanskey'
            },
            body: JSON.stringify({
                model: 'legal-claude-core',
                max_tokens: 8192,
                messages: [{ role: 'user', content: 'hello' }]
            })
        });
        const json = await response.json();
        console.log(JSON.stringify(json, null, 2));
    } catch (err) {
        console.error(err);
    }
})();
