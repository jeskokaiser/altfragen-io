export interface AnswerDistribution {
  a: number; // percentage
  b: number;
  c: number;
  d: number;
  e: number;
  total: number; // sample size
}

export interface Question {
  id: string;
  question: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionE: string;
  subject: string;
  correctAnswer: string;
  comment: string;
  filename: string;
  created_at?: string;
  difficulty: number;
  is_unclear?: boolean;
  marked_unclear_at?: string;
  university_id?: string | null;
  visibility?: 'private' | 'university' | 'public';
  user_id?: string | null;
  semester?: string | null;
  year?: string | null;
  image_key?: string | null;
  show_image_after_answer?: boolean;
  /** A second image, never shown before the answer. An only image is in `image_key`. */
  solution_image_key?: string | null;
  exam_name?: string | null;
  ai_commentary_status?: 'pending' | 'processing' | 'completed' | 'failed';
  ai_commentary_queued_at?: string;
  ai_commentary_processed_at?: string;
  question_case?: number | null;
  case_text?: string | null;

  // Answer distribution statistics
  first_answer_stats?: AnswerDistribution | null;
  first_answer_stats_updated_at?: string | null;
  first_answer_sample_size?: number;
}

export interface PdfProcessingTask {
  task_id: string;
  status: 'processing' | 'completed' | 'failed';
  message?: string;
}
