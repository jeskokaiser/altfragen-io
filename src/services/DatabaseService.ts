import { supabase } from '@/integrations/supabase/client';
import { Question } from '@/types/Question';
import type { TablesUpdate } from '@/integrations/supabase/types';
import { mapQuestionRow, mapQuestionRowWithStats } from './questionRowMapper';
import { fetchAllRows } from './fetchAllRows';

export const saveQuestions = async (
  questions: Question[],
  userId: string,
  universityId?: string | null,
) => {
  const { error } = await supabase.from('questions').insert(
    questions.map((q) => ({
      user_id: userId,
      question: q.question,
      option_a: q.optionA,
      option_b: q.optionB,
      option_c: q.optionC,
      option_d: q.optionD,
      option_e: q.optionE,
      subject: q.subject,
      correct_answer: q.correctAnswer,
      comment: q.comment,
      filename: q.filename,
      difficulty: q.difficulty,
      university_id: q.visibility === 'university' ? universityId : null,
      visibility: q.visibility || 'private',
      exam_semester: q.semester || null,
      exam_year: q.year || null,
      image_key: q.image_key || null,
      show_image_after_answer: q.show_image_after_answer || false,
      exam_name: q.exam_name || null,
      question_case: q.question_case || null,
      case_text: q.case_text || null,
    })),
  );

  if (error) throw error;

  const { data: insertedQuestions, error: fetchError } = await supabase
    .from('questions')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(questions.length);

  if (fetchError) throw fetchError;

  return insertedQuestions.map(mapQuestionRow);
};

export const fetchUniversityQuestions = async (universityId: string) => {
  if (!universityId) return [];

  // Select only essential columns for listing
  const questionColumns = `
    id,
    question,
    subject,
    filename,
    difficulty,
    is_unclear,
    marked_unclear_at,
    university_id,
    visibility,
    user_id,
    exam_semester,
    exam_year,
    exam_name,
    image_key,
    show_image_after_answer,
    question_case,
    case_text
  `;

  const { data, error } = await supabase
    .from('questions')
    .select(questionColumns)
    .eq('university_id', universityId)
    .eq('visibility', 'university')
    .order('created_at', { ascending: false });

  if (error) throw error;

  return data.map(mapQuestionRow);
};

export const updateQuestionVisibility = async (
  questionId: string,
  visibility: 'private' | 'university' | 'public',
  universityId?: string | null,
) => {
  const { data: existingQuestion } = await supabase
    .from('questions')
    .select('visibility')
    .eq('id', questionId)
    .single();

  if (
    (existingQuestion?.visibility === 'university' || existingQuestion?.visibility === 'public') &&
    visibility === 'private'
  ) {
    throw new Error('Fragen, die geteilt wurden, können nicht zurück auf privat gesetzt werden.');
  }

  const { error } = await supabase
    .from('questions')
    .update({
      visibility,
      university_id: visibility === 'university' ? universityId : null,
    })
    .eq('id', questionId);

  if (error) throw error;
  return true;
};

export const fetchAllQuestions = async (userId: string, universityId?: string | null) => {
  // Select only the columns needed for dashboard display
  const questionColumns = `
    id,
    question,
    subject,
    filename,
    created_at,
    difficulty,
    is_unclear,
    marked_unclear_at,
    university_id,
    visibility,
    user_id,
    exam_semester,
    exam_year,
    exam_name,
    image_key,
    show_image_after_answer
  `;

  // Each of the three reads can pass the API's row cap -- one university shares
  // 23,600 questions, one user has 20,981 -- so each is paged, newest first,
  // with the id breaking ties so that pages neither overlap nor skip.
  const personalQuestions = await fetchAllRows((from, to) =>
    supabase
      .from('questions')
      .select(questionColumns, { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to),
  );

  const universityQuestions = universityId
    ? await fetchAllRows((from, to) =>
        supabase
          .from('questions')
          .select(questionColumns, { count: 'exact' })
          .eq('university_id', universityId)
          .eq('visibility', 'university')
          .neq('user_id', userId) // Exclude questions created by the current user to avoid duplicates
          .order('created_at', { ascending: false })
          .order('id')
          .range(from, to),
      )
    : [];

  // Fetch public questions (only if user has a university_id)
  const publicQuestions = universityId
    ? await fetchAllRows((from, to) =>
        supabase
          .from('questions')
          .select(questionColumns, { count: 'exact' })
          .eq('visibility', 'public')
          .is('university_id', null) // Public questions have university_id = NULL
          .neq('user_id', userId) // Exclude questions created by the current user to avoid duplicates
          .order('created_at', { ascending: false })
          .order('id')
          .range(from, to),
      )
    : [];

  // For now, skip fetching user difficulties in the dashboard to improve performance
  // User difficulties will be fetched on-demand when questions are actually displayed
  const allQuestions = [...personalQuestions, ...universityQuestions, ...publicQuestions].map(
    mapQuestionRow,
  );

  return allQuestions;
};

export const fetchAllQuestionsPaginated = async (
  userId: string,
  universityId: string | null,
  page: number = 0,
  pageSize: number = 100,
) => {
  const questionColumns = `
    id,
    question,
    subject,
    filename,
    created_at,
    difficulty,
    is_unclear,
    marked_unclear_at,
    university_id,
    visibility,
    user_id,
    exam_semester,
    exam_year,
    exam_name,
    image_key,
    show_image_after_answer
  `;

  const from = page * pageSize;
  const to = from + pageSize - 1;

  // Fetch personal questions with pagination
  const {
    data: personalQuestions,
    error: personalError,
    count: personalCount,
  } = await supabase
    .from('questions')
    .select(questionColumns, { count: 'exact' })
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .range(from, to);

  if (personalError) throw personalError;

  let universityQuestions: any[] = [];
  let universityCount = 0;
  let publicQuestions: any[] = [];
  let publicCount = 0;

  if (universityId) {
    // Calculate remaining slots after personal questions
    const remainingSlots = pageSize - (personalQuestions?.length || 0);

    if (remainingSlots > 0) {
      // Calculate how many university questions we need
      const universityFrom = Math.max(0, from - (personalCount || 0));
      const universityTo = universityFrom + remainingSlots - 1;

      const {
        data: uniQuestions,
        error: uniError,
        count: uniCount,
      } = await supabase
        .from('questions')
        .select(questionColumns, { count: 'exact' })
        .eq('university_id', universityId)
        .eq('visibility', 'university')
        .neq('user_id', userId)
        .order('created_at', { ascending: false })
        .range(universityFrom, universityTo);

      if (uniError) throw uniError;

      universityQuestions = uniQuestions || [];
      universityCount = uniCount || 0;

      // Calculate remaining slots after university questions
      const remainingAfterUni =
        pageSize - (personalQuestions?.length || 0) - (universityQuestions?.length || 0);

      if (remainingAfterUni > 0) {
        // Fetch public questions
        const publicFrom = Math.max(0, from - (personalCount || 0) - (universityCount || 0));
        const publicTo = publicFrom + remainingAfterUni - 1;

        const {
          data: pubQuestions,
          error: pubError,
          count: pubCount,
        } = await supabase
          .from('questions')
          .select(questionColumns, { count: 'exact' })
          .eq('visibility', 'public')
          .is('university_id', null) // Public questions have university_id = NULL
          .neq('user_id', userId)
          .order('created_at', { ascending: false })
          .range(publicFrom, publicTo);

        if (pubError) throw pubError;

        publicQuestions = pubQuestions || [];
        publicCount = pubCount || 0;
      }
    }
  }

  const allQuestions = [
    ...(personalQuestions || []),
    ...universityQuestions,
    ...publicQuestions,
  ].map(mapQuestionRow);

  return {
    questions: allQuestions,
    totalCount: (personalCount || 0) + universityCount + publicCount,
    page,
    pageSize,
    hasMore: allQuestions.length === pageSize,
  };
};

export const fetchQuestionDetails = async (questionIds: string[]) => {
  if (!questionIds.length) return [];

  // Batch the question IDs to avoid URL length limits
  const BATCH_SIZE = 300;
  const batches: string[][] = [];

  for (let i = 0; i < questionIds.length; i += BATCH_SIZE) {
    batches.push(questionIds.slice(i, i + BATCH_SIZE));
  }

  // Fetch all batches in parallel
  const batchPromises = batches.map((batch) =>
    supabase.from('questions').select('*').in('id', batch),
  );

  const results = await Promise.allSettled(batchPromises);

  // Check for any failed batches
  const failedBatches = results.filter((r) => r.status === 'rejected');
  const succeededBatches = results.filter((r) => r.status === 'fulfilled');

  if (failedBatches.length > 0) {
    console.error(
      `Failed to fetch ${failedBatches.length} of ${batches.length} question batches:`,
      failedBatches.map((r: any) => r.reason),
    );

    // If all batches failed, throw an error
    if (failedBatches.length === batches.length) {
      throw new Error('Failed to fetch any question details. Please try again.');
    }

    // If more than 30% of batches failed, throw an error
    if (failedBatches.length / batches.length > 0.3) {
      throw new Error(
        `Failed to fetch ${failedBatches.length} of ${batches.length} question batches. ` +
          'Please check your connection and try again.',
      );
    }
  }

  // Check for Supabase errors in successful responses
  const batchesWithErrors = succeededBatches.filter((r: any) => r.value.error);
  if (batchesWithErrors.length > 0) {
    console.error(
      `Database errors in ${batchesWithErrors.length} batches:`,
      batchesWithErrors.map((r: any) => r.value.error),
    );

    // If all successful requests have errors, throw
    if (batchesWithErrors.length === succeededBatches.length) {
      throw new Error('Database error while fetching questions. Please try again.');
    }
  }

  const allData = succeededBatches
    .filter((r: any) => !r.value.error)
    .flatMap((r: any) => r.value.data || []);

  return allData.map(mapQuestionRowWithStats);
};

export const fetchQuestionsByFilename = async (
  filename: string,
  userId: string,
): Promise<Question[]> => {
  const { data, error } = await supabase
    .from('questions')
    .select('*')
    .eq('user_id', userId)
    .eq('filename', filename)
    .order('created_at', { ascending: true });

  if (error) throw error;

  return data.map(mapQuestionRow);
};

export const fetchQuestionsByExamName = async (
  examName: string,
  page: number = 0,
  pageSize: number = 20,
): Promise<{ questions: Question[]; totalCount: number }> => {
  const from = page * pageSize;
  const to = from + pageSize - 1;

  // First get the count
  const { count, error: countError } = await supabase
    .from('questions')
    .select('*', { count: 'exact', head: true })
    .eq('exam_name', examName);

  if (countError) throw countError;

  // Then fetch the data - sort by question_case ASC, then question_exam_number ASC
  // Use nulls last to handle null values properly
  const { data, error } = await supabase
    .from('questions')
    .select('*')
    .eq('exam_name', examName)
    .order('question_case', { ascending: true, nullsFirst: false })
    .order('question_exam_number', { ascending: true, nullsFirst: false })
    .range(from, to);

  if (error) throw error;

  const questions = data.map(mapQuestionRow);

  return {
    questions,
    totalCount: count || 0,
  };
};

/**
 * Writes the given fields of a question and returns it as stored.
 *
 * A change of `visibility` brings `university_id` with it: the university's
 * when the question is shared with one, none otherwise. The database refuses a
 * change that breaks this rule. Pass `visibility` with the editing user's
 * `universityId`, and only when it changes or the question is the user's own
 * -- passing it unchanged for someone else's question would move another
 * university's question to the editor's.
 */
export const updateQuestion = async (
  questionId: string,
  updates: Partial<Question>,
  universityId?: string | null,
): Promise<Question> => {
  const updateData: TablesUpdate<'questions'> = {};

  if (updates.question !== undefined) updateData.question = updates.question;
  if (updates.optionA !== undefined) updateData.option_a = updates.optionA;
  if (updates.optionB !== undefined) updateData.option_b = updates.optionB;
  if (updates.optionC !== undefined) updateData.option_c = updates.optionC;
  if (updates.optionD !== undefined) updateData.option_d = updates.optionD;
  if (updates.optionE !== undefined) updateData.option_e = updates.optionE;
  if (updates.correctAnswer !== undefined) updateData.correct_answer = updates.correctAnswer;
  if (updates.comment !== undefined) updateData.comment = updates.comment;
  if (updates.subject !== undefined) updateData.subject = updates.subject;
  if (updates.difficulty !== undefined) updateData.difficulty = updates.difficulty;
  if (updates.image_key !== undefined) updateData.image_key = updates.image_key;
  if (updates.question_case !== undefined) updateData.question_case = updates.question_case;
  if (updates.case_text !== undefined) updateData.case_text = updates.case_text;
  if (updates.semester !== undefined) updateData.exam_semester = updates.semester;
  if (updates.year !== undefined) updateData.exam_year = updates.year;
  if (updates.exam_name !== undefined) updateData.exam_name = updates.exam_name;
  if (updates.visibility !== undefined) {
    if (updates.visibility === 'university' && !universityId) {
      throw new Error('A question can only be shared with a university the user belongs to.');
    }
    updateData.visibility = updates.visibility;
    updateData.university_id = updates.visibility === 'university' ? universityId : null;
  }
  if (updates.show_image_after_answer !== undefined) {
    updateData.show_image_after_answer = updates.show_image_after_answer;
  }

  const { data: updatedQuestion, error } = await supabase
    .from('questions')
    .update(updateData)
    .eq('id', questionId)
    .select()
    .single();

  if (error) throw error;

  return mapQuestionRow(updatedQuestion);
};
