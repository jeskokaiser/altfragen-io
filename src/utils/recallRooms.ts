import type { RecallRoom, Semester } from '@/types/RecallRoom';

/** The winter term goes over two years: "WS 2026/27", but "SS 2026". */
export const semesterLabel = ({ examSemester, examYear }: Semester) =>
  examSemester === 'WS'
    ? `WS ${examYear}/${String((Number(examYear) + 1) % 100).padStart(2, '0')}`
    : `${examSemester} ${examYear}`;

/** What a room is called: "E3, WS 2026/27". */
export const roomTitle = (room: RecallRoom) => `${room.examName}, ${semesterLabel(room)}`;

/** The semester a day belongs to: summer from April to September, or else winter. */
export const semesterOf = (day: Date): Semester => {
  const month = day.getMonth();
  const year = day.getFullYear();
  if (month >= 3 && month <= 8) return { examSemester: 'SS', examYear: String(year) };
  return { examSemester: 'WS', examYear: String(month < 3 ? year - 1 : year) };
};

/** The semester before this day's, its own and the next. */
export const semestersAround = (day: Date): Semester[] =>
  [-6, 0, 6].map((months) => semesterOf(new Date(day.getFullYear(), day.getMonth() + months, 1)));

/**
 * The rooms for an exam somebody has put on their list. It can be linked to several
 * question sets, and people keep the exams of past semesters: the name is not enough.
 */
export const roomsForExam = (rooms: RecallRoom[], examNames: string[], dueDate: string) => {
  const names = examNames.map((name) => name.toLowerCase());
  const { examSemester, examYear } = semesterOf(new Date(dueDate));
  return rooms.filter(
    (room) =>
      names.includes(room.examName.toLowerCase()) &&
      room.examSemester === examSemester &&
      room.examYear === examYear,
  );
};
