import { chatCompletion } from "./llm/client";
import { resolveModelByRole } from "./llm/model-routing";

async function main() {
    try {
        console.log("Translation model:", resolveModelByRole("translation"));
        const response = await chatCompletion(
            resolveModelByRole("translation"),
            [{ role: "user", content: "Hello, translate 'hello' into Chinese." }],
            undefined,
            100,
            0
        );
        console.log("Success:", JSON.stringify(response));
    } catch (e: any) {
        console.error("Error calling model:", e.message || e);
    }
}
main();
