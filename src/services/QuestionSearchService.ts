import { supabase } from '@/integrations/supabase/client';
import { Question } from '@/types/Question';
import {
  QuestionSearchOptions,
  QuestionSearchResult,
  SortField,
} from '@/types/QuestionSearchFilters';

/**
 * Not `neq`: that also leaves out every question without an owner, as those of a deleted
 * account and those a university has written down together.
 */
const notOwnedBy = (userId: string) => `user_id.is.null,user_id.neq.${userId}`;

export const searchQuestions = async (
  options: QuestionSearchOptions,
): Promise<QuestionSearchResult> => {
  const {
    searchText,
    filters,
    page = 0,
    pageSize = 50,
    sortBy = 'created_at',
    sortDirection = 'desc',
    userId,
    universityId,
  } = options;

  const from = page * pageSize;
  const to = from + pageSize - 1;

  const questionColumns = `
    id,
    question,
    option_a,
    option_b,
    option_c,
    option_d,
    option_e,
    subject,
    correct_answer,
    comment,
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
    show_image_after_answer,
    solution_image_key
  `;

  // Build queries for personal, university, and public questions

  // Personal questions query
  let personalQuery = supabase
    .from('questions')
    .select(questionColumns, { count: 'exact' })
    .eq('user_id', userId);

  // University questions query
  let universityQuery = universityId
    ? supabase
        .from('questions')
        .select(questionColumns, { count: 'exact' })
        .eq('university_id', universityId)
        .eq('visibility', 'university')
        .or(notOwnedBy(userId))
    : null;

  // Public questions query (only if user has a university_id)
  let publicQuery = universityId
    ? supabase
        .from('questions')
        .select(questionColumns, { count: 'exact' })
        .eq('visibility', 'public')
        .is('university_id', null) // Public questions have university_id = NULL
        .or(notOwnedBy(userId))
    : null;

  // Apply full-text search if provided
  // Using ilike for pattern matching (case-insensitive)
  // Note: For better performance with large datasets, consider setting up a full-text search index
  if (searchText && searchText.trim()) {
    const searchTerm = `%${searchText.trim()}%`;
    personalQuery = personalQuery.ilike('question', searchTerm);
    if (universityQuery) {
      universityQuery = universityQuery.ilike('question', searchTerm);
    }
    if (publicQuery) {
      publicQuery = publicQuery.ilike('question', searchTerm);
    }
  }

  // Apply filters
  if (filters) {
    // Subject filter
    if (filters.subject) {
      personalQuery = personalQuery.eq('subject', filters.subject);
      if (universityQuery) {
        universityQuery = universityQuery.eq('subject', filters.subject);
      }
      if (publicQuery) {
        publicQuery = publicQuery.eq('subject', filters.subject);
      }
    }

    // Exam name (module) filter
    if (filters.examName) {
      personalQuery = personalQuery.eq('exam_name', filters.examName);
      if (universityQuery) {
        universityQuery = universityQuery.eq('exam_name', filters.examName);
      }
      if (publicQuery) {
        publicQuery = publicQuery.eq('exam_name', filters.examName);
      }
    }

    // Semester filter
    if (filters.semester) {
      personalQuery = personalQuery.eq('exam_semester', filters.semester);
      if (universityQuery) {
        universityQuery = universityQuery.eq('exam_semester', filters.semester);
      }
      if (publicQuery) {
        publicQuery = publicQuery.eq('exam_semester', filters.semester);
      }
    }

    // Year filter
    if (filters.year) {
      personalQuery = personalQuery.eq('exam_year', filters.year);
      if (universityQuery) {
        universityQuery = universityQuery.eq('exam_year', filters.year);
      }
      if (publicQuery) {
        publicQuery = publicQuery.eq('exam_year', filters.year);
      }
    }

    // Difficulty filter
    if (filters.difficulty !== null && filters.difficulty !== undefined) {
      personalQuery = personalQuery.eq('difficulty', filters.difficulty);
      if (universityQuery) {
        universityQuery = universityQuery.eq('difficulty', filters.difficulty);
      }
      if (publicQuery) {
        publicQuery = publicQuery.eq('difficulty', filters.difficulty);
      }
    }

    // Visibility filter
    if (filters.visibility && filters.visibility.length > 0) {
      personalQuery = personalQuery.in('visibility', filters.visibility);
      if (universityQuery) {
        universityQuery = universityQuery.in('visibility', filters.visibility);
      }
      if (publicQuery) {
        publicQuery = publicQuery.in('visibility', filters.visibility);
      }
    }

    // Filename filter
    if (filters.filename) {
      personalQuery = personalQuery.eq('filename', filters.filename);
      if (universityQuery) {
        universityQuery = universityQuery.eq('filename', filters.filename);
      }
      if (publicQuery) {
        publicQuery = publicQuery.eq('filename', filters.filename);
      }
    }
  }

  // Map sort field to database column name
  const getSortColumn = (field: SortField): string => {
    const columnMap: Record<SortField, string> = {
      created_at: 'created_at',
      subject: 'subject',
      difficulty: 'difficulty',
      exam_name: 'exam_name',
      exam_year: 'exam_year',
    };
    return columnMap[field] || 'created_at';
  };

  const sortColumn = getSortColumn(sortBy);
  const ascending = sortDirection === 'asc';

  // Apply pagination and ordering
  personalQuery = personalQuery.order(sortColumn, { ascending }).range(from, to);
  if (universityQuery) {
    universityQuery = universityQuery.order(sortColumn, { ascending }).range(from, to);
  }
  if (publicQuery) {
    publicQuery = publicQuery.order(sortColumn, { ascending }).range(from, to);
  }

  // Execute queries
  const [personalResult, universityResult, publicResult] = await Promise.all([
    personalQuery,
    universityQuery || Promise.resolve({ data: [], error: null, count: 0 }),
    publicQuery || Promise.resolve({ data: [], error: null, count: 0 }),
  ]);

  // Combine results
  const allQuestions: any[] = [];
  let totalCount = 0;

  if (!personalResult.error && personalResult.data) {
    allQuestions.push(...personalResult.data);
    totalCount += personalResult.count || 0;
  }

  if (universityResult && !universityResult.error && universityResult.data) {
    allQuestions.push(...universityResult.data);
    totalCount += universityResult.count || 0;
  }

  if (!publicResult.error && publicResult.data) {
    allQuestions.push(...publicResult.data);
    totalCount += publicResult.count || 0;
  }

  // Map to Question format
  const mappedQuestions: Question[] = allQuestions.map((q) => ({
    id: q.id,
    question: q.question,
    optionA: q.option_a,
    optionB: q.option_b,
    optionC: q.option_c,
    optionD: q.option_d,
    optionE: q.option_e,
    subject: q.subject,
    correctAnswer: q.correct_answer,
    comment: q.comment,
    filename: q.filename,
    created_at: q.created_at,
    difficulty: q.difficulty,
    is_unclear: q.is_unclear,
    marked_unclear_at: q.marked_unclear_at,
    university_id: q.university_id,
    visibility: (q.visibility as 'private' | 'university' | 'public') || 'private',
    user_id: q.user_id,
    semester: q.exam_semester || null,
    year: q.exam_year || null,
    image_key: q.image_key || null,
    show_image_after_answer: q.show_image_after_answer || false,
    solution_image_key: q.solution_image_key || null,
    exam_name: q.exam_name || null,
  }));

  // Remove duplicates (in case a question matches multiple criteria)
  const uniqueQuestions = Array.from(new Map(mappedQuestions.map((q) => [q.id, q])).values());

  return {
    questions: uniqueQuestions,
    totalCount,
    page,
    pageSize,
    hasMore: uniqueQuestions.length === pageSize,
  };
};

/**
 * Every subject among the questions the user may read, sorted the German way.
 *
 * The database function returns them as one array, so the API's row cap does
 * not apply; reading the `subject` column instead meant reading every visible
 * question, and the large university's members lost 24 of their 121 subjects
 * past the cap. The empty subject that 34k questions carry is kept: the
 * subject picker shows it as "unknown".
 */
export const listQuestionSubjects = async (): Promise<string[]> => {
  const { data, error } = await supabase.rpc('list_question_subjects');

  if (error) throw error;
  return [...(data ?? [])].sort((a, b) => a.localeCompare(b, 'de'));
};

/**
 * Every exam name among the questions the user may read, sorted as the admin
 * editor always showed them (by code unit, not by locale).
 *
 * One array from the database, like `listQuestionSubjects`: the admin sees
 * more than 24,000 named questions, past the API's row cap.
 */
export const listQuestionExamNames = async (): Promise<string[]> => {
  const { data, error } = await supabase.rpc('list_question_exam_names');

  if (error) throw error;
  return (data ?? []).filter(Boolean).sort();
};

/**
 * How many questions of one exam a university shares, and how many of them have no
 * subject: what the admin form is about to change. Counts only what the user may
 * read, so another university's questions count as none.
 */
export const countExamQuestions = async (
  universityId: string,
  examName: string,
): Promise<{ total: number; withoutSubject: number }> => {
  const count = () =>
    supabase
      .from('questions')
      .select('id', { count: 'exact', head: true })
      .eq('university_id', universityId)
      .eq('exam_name', examName);

  const results = await Promise.all([count(), count().eq('subject', '')]);
  const [total, withoutSubject] = results.map((result) => {
    if (result.error) throw result.error;
    if (result.count === null) throw new Error('No count for the questions of an exam');
    return result.count;
  });
  return { total, withoutSubject };
};

/**
 * Exam names containing `searchTerm`, for the upload form's suggestions: the
 * names of the five most recently created matching questions, deduplicated.
 *
 * Five rows, not five names -- the newest questions usually share one exam, so
 * this often suggests a single name.
 */
export const suggestExamNames = async (searchTerm: string): Promise<string[]> => {
  const { data, error } = await supabase
    .from('questions')
    .select('exam_name')
    .ilike('exam_name', `%${searchTerm}%`)
    .order('created_at', { ascending: false })
    .limit(5);

  if (error) throw error;

  const names = (data ?? []).map((row) => row.exam_name).filter((name): name is string => !!name);
  return [...new Set(names)];
};

// Helper function to get distinct filter values
export const getFilterOptions = async (userId: string, universityId?: string | null) => {
  // Get subjects
  const personalSubjectsQuery = supabase.from('questions').select('subject').eq('user_id', userId);

  const universitySubjectsQuery = universityId
    ? supabase
        .from('questions')
        .select('subject')
        .eq('university_id', universityId)
        .eq('visibility', 'university')
    : null;

  const publicSubjectsQuery = universityId
    ? supabase
        .from('questions')
        .select('subject')
        .eq('visibility', 'public')
        .is('university_id', null) // Public questions have university_id = NULL
    : null;

  // Get exam names
  const personalExamNamesQuery = supabase
    .from('questions')
    .select('exam_name')
    .eq('user_id', userId)
    .not('exam_name', 'is', null);

  const universityExamNamesQuery = universityId
    ? supabase
        .from('questions')
        .select('exam_name')
        .eq('university_id', universityId)
        .eq('visibility', 'university')
        .not('exam_name', 'is', null)
    : null;

  const publicExamNamesQuery = universityId
    ? supabase
        .from('questions')
        .select('exam_name')
        .eq('visibility', 'public')
        .is('university_id', null) // Public questions have university_id = NULL
        .not('exam_name', 'is', null)
    : null;

  // Get semesters
  const personalSemestersQuery = supabase
    .from('questions')
    .select('exam_semester')
    .eq('user_id', userId)
    .not('exam_semester', 'is', null);

  const universitySemestersQuery = universityId
    ? supabase
        .from('questions')
        .select('exam_semester')
        .eq('university_id', universityId)
        .eq('visibility', 'university')
        .not('exam_semester', 'is', null)
    : null;

  const publicSemestersQuery = universityId
    ? supabase
        .from('questions')
        .select('exam_semester')
        .eq('visibility', 'public')
        .is('university_id', null) // Public questions have university_id = NULL
        .not('exam_semester', 'is', null)
    : null;

  // Get years
  const personalYearsQuery = supabase
    .from('questions')
    .select('exam_year')
    .eq('user_id', userId)
    .not('exam_year', 'is', null);

  const universityYearsQuery = universityId
    ? supabase
        .from('questions')
        .select('exam_year')
        .eq('university_id', universityId)
        .eq('visibility', 'university')
        .not('exam_year', 'is', null)
    : null;

  const publicYearsQuery = universityId
    ? supabase
        .from('questions')
        .select('exam_year')
        .eq('visibility', 'public')
        .is('university_id', null) // Public questions have university_id = NULL
        .not('exam_year', 'is', null)
    : null;

  const [
    personalSubjects,
    universitySubjects,
    publicSubjects,
    personalExamNames,
    universityExamNames,
    publicExamNames,
    personalSemesters,
    universitySemesters,
    publicSemesters,
    personalYears,
    universityYears,
    publicYears,
  ] = await Promise.all([
    personalSubjectsQuery,
    universitySubjectsQuery || Promise.resolve({ data: [], error: null }),
    publicSubjectsQuery || Promise.resolve({ data: [], error: null }),
    personalExamNamesQuery,
    universityExamNamesQuery || Promise.resolve({ data: [], error: null }),
    publicExamNamesQuery || Promise.resolve({ data: [], error: null }),
    personalSemestersQuery,
    universitySemestersQuery || Promise.resolve({ data: [], error: null }),
    publicSemestersQuery || Promise.resolve({ data: [], error: null }),
    personalYearsQuery,
    universityYearsQuery || Promise.resolve({ data: [], error: null }),
    publicYearsQuery || Promise.resolve({ data: [], error: null }),
  ]);

  // Helper function to filter out empty/null values
  const filterValid = (value: any): value is string => {
    return value != null && typeof value === 'string' && value.trim() !== '';
  };

  // Combine and deduplicate
  const subjects = Array.from(
    new Set([
      ...(personalSubjects.data || []).map((q: any) => q.subject).filter(filterValid),
      ...(universitySubjects?.data || []).map((q: any) => q.subject).filter(filterValid),
      ...(publicSubjects.data || []).map((q: any) => q.subject).filter(filterValid),
    ]),
  ).sort((a, b) => a.localeCompare(b, 'de'));

  const examNames = Array.from(
    new Set([
      ...(personalExamNames.data || []).map((q: any) => q.exam_name).filter(filterValid),
      ...(universityExamNames?.data || []).map((q: any) => q.exam_name).filter(filterValid),
      ...(publicExamNames.data || []).map((q: any) => q.exam_name).filter(filterValid),
    ]),
  ).sort((a, b) => a.localeCompare(b, 'de'));

  const semesters = Array.from(
    new Set([
      ...(personalSemesters.data || []).map((q: any) => q.exam_semester).filter(filterValid),
      ...(universitySemesters?.data || []).map((q: any) => q.exam_semester).filter(filterValid),
      ...(publicSemesters.data || []).map((q: any) => q.exam_semester).filter(filterValid),
    ]),
  ).sort();

  const years = Array.from(
    new Set([
      ...(personalYears.data || []).map((q: any) => q.exam_year).filter(filterValid),
      ...(universityYears?.data || []).map((q: any) => q.exam_year).filter(filterValid),
      ...(publicYears.data || []).map((q: any) => q.exam_year).filter(filterValid),
    ]),
  ).sort((a, b) => b.localeCompare(a)); // Sort descending (newest first)

  return {
    subjects,
    examNames,
    semesters,
    years,
  };
};
