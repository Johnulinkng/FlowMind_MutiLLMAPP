declare module "word-extractor" {
    class WordExtractor {
        extract(filePath: string): Promise<WordExtractor.Document>;
    }

    namespace WordExtractor {
        interface Document {
            getBody(): string;
            getFootnotes(): string;
            getHeaders(): string;
            getAnnotations(): string;
        }
    }

    export = WordExtractor;
}
