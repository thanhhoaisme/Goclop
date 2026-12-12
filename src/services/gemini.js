const FALLBACK = {
  full: [
    { id: 'q1', type: 'choice', prompt: 'Điều gì đang giúp em có nhiều năng lượng hôm nay?', options: ['Em đã hoàn thành một mục tiêu nhỏ', 'Em được bạn bè hoặc gia đình động viên', 'Em hiểu bài hơn hôm qua', 'Một điều khác'] },
    { id: 'q2', type: 'text', prompt: 'Em muốn ghi nhận điều tích cực nào của bản thân hôm nay?', placeholder: 'Một điều nhỏ em tự hào...' }
  ],
  stable: [
    { id: 'q1', type: 'choice', prompt: 'Hôm nay việc học của em đang ở nhịp độ nào?', options: ['Khá thoải mái', 'Có một vài phần cần ôn lại', 'Em muốn sắp xếp lại thời gian', 'Chưa rõ, em muốn bắt đầu từ việc nhỏ'] },
    { id: 'q2', type: 'text', prompt: 'Có điều gì em muốn làm tốt hơn vào ngày mai?', placeholder: 'Em có thể viết ngắn gọn...' }
  ],
  low: [
    { id: 'q1', type: 'choice', prompt: 'Điều gì đang khiến em hơi xuống năng lượng?', options: ['Bài vở hơi nhiều', 'Một môn học đang khó', 'Thiếu thời gian nghỉ ngơi', 'Chuyện khác'] },
    { id: 'q2', type: 'choice', prompt: 'Lúc này điều gì có thể giúp em dễ chịu hơn một chút?', options: ['Nghỉ ngắn và uống nước', 'Chia bài tập thành việc nhỏ', 'Nhờ bạn hoặc thầy cô hỗ trợ', 'Em muốn chia sẻ thêm'] }
  ],
  overloaded: [
    { id: 'q1', type: 'choice', prompt: 'Điều gì đang tạo áp lực lớn nhất cho em lúc này?', options: ['Khối lượng bài ôn tập', 'Lo lắng về kỳ thi lớp 10', 'Một môn học cụ thể', 'Kỳ vọng từ bản thân hoặc gia đình', 'Chuyện khác'] },
    { id: 'q2', type: 'choice', prompt: 'Em mong nhận được sự hỗ trợ nào trước tiên?', options: ['Cùng sắp xếp lại kế hoạch học', 'Được thầy cô lắng nghe riêng', 'Nhờ bạn giải thích một bài khó', 'Tạm nghỉ để bình tĩnh lại'] },
    { id: 'q3', type: 'text', prompt: 'Có điều gì em muốn GVCN biết để đồng hành cùng em không?', placeholder: 'Chỉ chia sẻ điều em cảm thấy thoải mái...' }
  ],
  red: [
    { id: 'q1', type: 'choice', prompt: 'Lúc này em có đang ở nơi an toàn và có người lớn đáng tin cậy ở gần không?', options: ['Có', 'Em chưa chắc', 'Em muốn liên hệ thầy cô/người thân ngay'] },
    { id: 'q2', type: 'choice', prompt: 'Em muốn được hỗ trợ theo cách nào ngay lúc này?', options: ['Nhờ GVCN liên hệ với em sớm', 'Nói chuyện với người thân/người lớn em tin tưởng', 'Em cần một khoảng nghỉ yên tĩnh'] },
    { id: 'q3', type: 'text', prompt: 'Em muốn nhắn điều gì để thầy cô hiểu và hỗ trợ em tốt hơn?', placeholder: 'Em có thể viết một vài từ cũng được...' }
  ]
};

const EMOTION_LABELS = {
  full: 'Đầy pin', stable: 'Ổn áp', low: 'Hơi tụt pin', overloaded: 'Quá tải', red: 'Báo động đỏ'
};

function normalizeQuestions(data) {
  if (!data || !Array.isArray(data.questions) || data.questions.length < 2) throw new Error('Invalid question payload');
  return data.questions.slice(0, 3).map((q, index) => {
    const id = `q${index + 1}`;
    const type = q.type === 'choice' ? 'choice' : 'text';
    const question = String(q.prompt || '').trim().slice(0, 220);
    if (!question) throw new Error('Empty question');
    return {
      id,
      type,
      prompt: question,
      options: type === 'choice' && Array.isArray(q.options)
        ? q.options.slice(0, 5).map(v => String(v).trim().slice(0, 100)).filter(Boolean)
        : [],
      placeholder: type === 'text' ? String(q.placeholder || 'Em có thể chia sẻ ngắn gọn...').slice(0, 120) : ''
    };
  });
}

async function generateSupportQuestions(emotion) {
  const fallback = FALLBACK[emotion] || FALLBACK.stable;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { questions: fallback, source: 'fallback' };

  const schema = {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 2,
        maxItems: 3,
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['choice', 'text'] },
            prompt: { type: 'string' },
            options: { type: 'array', items: { type: 'string' } },
            placeholder: { type: 'string' }
          },
          required: ['type', 'prompt']
        }
      }
    },
    required: ['questions']
  };

  const instructions = [
    'Bạn là trợ lý gợi mở cảm xúc thân thiện cho học sinh lớp 9 tại Việt Nam.',
    'Chỉ tạo câu hỏi đồng cảm, ngắn, không phán xét, không chẩn đoán và không đưa ra kết luận tâm lý.',
    'Không yêu cầu thông tin định danh, địa chỉ, số điện thoại hoặc bí mật gia đình.',
    'Với cảm xúc Báo động đỏ, nhẹ nhàng khuyến khích em tìm một người lớn đáng tin cậy/GVCN ngay; không thay thế hỗ trợ trực tiếp.',
    'Tạo 2-3 câu hỏi. Mỗi câu là choice (2-5 lựa chọn) hoặc text. Trả lời bằng JSON theo schema.',
    `Mức cảm xúc hiện tại: ${EMOTION_LABELS[emotion] || 'Ổn áp'}.`
  ].join('\n');

  const models = [...new Set([process.env.GEMINI_MODEL || 'gemini-3.8-flash', 'gemini-3.5-flash-lite'])];
  try {
    let lastError = null;
    for (const model of models) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: instructions }] }],
            generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, temperature: 0.65 }
          })
        });
        if (!response.ok) {
          lastError = new Error(`Gemini HTTP ${response.status} (${model})`);
          continue;
        }
        const body = await response.json();
        const output = body.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('');
        const parsed = JSON.parse(output || '{}');
        return { questions: normalizeQuestions(parsed), source: 'gemini' };
      } catch (err) {
        lastError = err;
      } finally {
        clearTimeout(timeout);
      }
    }
    throw lastError || new Error('Gemini unavailable');
  } catch (error) {
    console.warn('[Gemini] Using local fallback:', error.message);
    return { questions: fallback, source: 'fallback' };
  }
}

module.exports = { generateSupportQuestions };
