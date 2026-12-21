import { describe, expect, it } from 'vitest'
import { hourLabel, scheduleWords } from '@/lib/campaign/schedule-words'

const MANILA = -480
const NEW_YORK = 300
const DELHI = -330

describe('schedules on the reader’s clock', () => {
  it('converts the stored UTC hour and says when the day changes', () => {
    expect(hourLabel(8, 0)).toBe('8:00 AM')
    expect(hourLabel(0, MANILA)).toBe('8:00 AM')
    expect(hourLabel(16, MANILA)).toBe('12:00 AM the next day')
    expect(hourLabel(2, NEW_YORK)).toBe('9:00 PM the day before')
    expect(hourLabel(8, DELHI)).toBe('1:30 PM')
  })

  it('names the day the organizer will see', () => {
    expect(scheduleWords(null, 8, MANILA)).toBe('Only when you use it')
    expect(scheduleWords('daily', 1, MANILA)).toBe('Every day at 9:00 AM')
    expect(scheduleWords('weekly:1', 1, MANILA)).toBe('Every Monday at 9:00 AM')
    expect(scheduleWords('weekly:6', 20, MANILA)).toBe('Every Sunday at 4:00 AM')
    expect(scheduleWords('weekly:0', 2, NEW_YORK)).toBe('Every Saturday at 9:00 PM')
    expect(scheduleWords('monthly:5', 20, MANILA)).toBe('Every month on day 5, 4:00 AM the next day')
  })
})
