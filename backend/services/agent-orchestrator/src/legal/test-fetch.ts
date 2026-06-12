import { chatCompletion } from "./llm/client";
import { resolveModelByRole } from "./llm/model-routing";

async function main() {
    try {
        console.log("Translation model:", resolveModelByRole("translation"));
        const response = await chatCompletion(
            resolveModelByRole("translation"),
            [
                { role: "system", content: "You are a JSON assistant. Respond with JSON containing a message key." },
                { role: "user", content: "Hello, translate 'hello' into Chinese." }
            ],
            undefined,
            100,
            0,
            { responseFormat: { type: "json_object" } }
        );
        console.log("Success:", JSON.stringify(response));
    } catch (e: any) {
        console.error("Error calling model:", e.message || e);
    }
}
main();
