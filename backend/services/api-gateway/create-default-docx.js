const fs = require('fs');
const docx = require('docx');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } = docx;

const doc = new Document({
    sections: [
        {
            properties: {},
            children: [
                new Paragraph({
                    text: '国家知识产权局 / PCT 标准格式文书',
                    heading: HeadingLevel.HEADING_1,
                    alignment: AlignmentType.CENTER
                }),
                new Paragraph({ text: '' }),
                new Paragraph({
                    children: [
                        new TextRun({ text: '出具时间：{{generation_date}}', bold: true }),
                    ]
                }),
                new Paragraph({ text: '' }),
                new Paragraph({ text: '=========== 以下为智能草拟正文 ===========' }),
                new Paragraph({ text: '' }),
                // docxtemplater will replace this single TextRun spanning the draft_content!
                new Paragraph({
                    children: [
                        new TextRun('{{draft_content}}')
                    ]
                }),
                new Paragraph({ text: '' }),
                new Paragraph({ text: '=========== 签字及代理机构说明 ===========' }),
                new Paragraph({
                    children: [
                        new TextRun({ text: '经办律师：_______________', italic: true }),
                    ]
                }),
                new Paragraph({
                    children: [
                        new TextRun({ text: '审查建议：以上权利要求重组与反驳策略由 FlowMind Legal Agent 自动提取并交叉印证，请律师在使用前最终核查保护范围。', size: 20 }),
                    ]
                })
            ]
        }
    ]
});

Packer.toBuffer(doc).then((buffer) => {
    fs.mkdirSync('./templates', { recursive: true });
    fs.writeFileSync('./templates/default.docx', buffer);
    console.log('[Setup] Created templates/default.docx successfully');
});
