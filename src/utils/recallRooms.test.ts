import { describe, expect, it } from 'vitest';
import { roomsForExam, roomTitle, semesterLabel, semesterOf, semestersAround } from './recallRooms';

const room = (examName: string, examSemester = 'WS', examYear = '2026') => ({
  id: `${examName}-${examSemester}-${examYear}`,
  examName,
  examSemester,
  examYear,
  opensAt: '2027-02-15T15:00:00Z',
});

describe('semesterLabel', () => {
  it('names both years of a winter term, also over the turn of a century', () => {
    expect(semesterLabel({ examSemester: 'WS', examYear: '2026' })).toBe('WS 2026/27');
    expect(semesterLabel({ examSemester: 'WS', examYear: '2099' })).toBe('WS 2099/00');
    expect(semesterLabel({ examSemester: 'SS', examYear: '2027' })).toBe('SS 2027');
    expect(roomTitle(room('E3'))).toBe('E3, WS 2026/27');
  });
});

describe('semesterOf', () => {
  it.each([
    [2026, 9, 1, 'WS', '2026'],
    [2026, 11, 31, 'WS', '2026'],
    // After New Year it is still the winter term that has begun the year before.
    [2027, 0, 1, 'WS', '2026'],
    [2027, 2, 31, 'WS', '2026'],
    [2027, 3, 1, 'SS', '2027'],
    [2027, 8, 30, 'SS', '2027'],
  ])('%i, month %i, day %i: %s %s', (year, month, day, examSemester, examYear) => {
    expect(semesterOf(new Date(year, month, day))).toEqual({ examSemester, examYear });
  });
});

describe('semestersAround', () => {
  it('gives three in a row, also on the last day of a long month', () => {
    const labels = (day: Date) => semestersAround(day).map(semesterLabel);
    expect(labels(new Date(2027, 1, 15))).toEqual(['SS 2026', 'WS 2026/27', 'SS 2027']);
    expect(labels(new Date(2026, 9, 1))).toEqual(['SS 2026', 'WS 2026/27', 'SS 2027']);
    expect(labels(new Date(2027, 7, 31))).toEqual(['WS 2026/27', 'SS 2027', 'WS 2027/28']);
  });
});

describe('roomsForExam', () => {
  const rooms = [room('E3'), room('E3', 'SS', '2026'), room('C2'), room('C2 MC')];

  it('finds the room of the question set in the semester of the exam', () => {
    expect(roomsForExam(rooms, ['E3'], '2027-02-15T00:00:00Z')).toEqual([rooms[0]]);
    expect(roomsForExam(rooms, ['e3'], '2026-07-13T00:00:00Z')).toEqual([rooms[1]]);
    expect(roomsForExam(rooms, ['E3'], '2025-07-13T00:00:00Z')).toEqual([]);
  });

  it('finds one for each question set of an exam, and none that only looks alike', () => {
    expect(roomsForExam(rooms, ['C2', 'C2 MC'], '2027-02-15T00:00:00Z')).toEqual(rooms.slice(2));
    expect(roomsForExam(rooms, ['C2'], '2027-02-15T00:00:00Z')).toEqual([rooms[2]]);
    expect(roomsForExam(rooms, [], '2027-02-15T00:00:00Z')).toEqual([]);
  });
});
