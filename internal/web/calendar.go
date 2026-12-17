package web

import (
	"html/template"
	"time"
)

// This file builds the calendar of the day picker.

// calendar is the day picker: whole weeks, Monday to Sunday, from the week of the first day
// with menus to the week of the last. Only days with menus link anywhere. app.js marks today
// and the days before it, so a page saved for offline use stays right on later days.
type calendar struct {
	Month    template.HTML // "December", or "December – January" across a month's end
	Weekdays []weekdayHead // Monday first
	Weeks    [][]calendarDay
}

type weekdayHead struct {
	Initial, Name template.HTML // "M" and "Monday", in both languages
}

type calendarDay struct {
	Date     string        // YYYY-MM-DD
	Day      int           // the day of the month
	Name     template.HTML // e.g. "Tuesday 8 December", for screen readers
	Short    [2]string     // "Tue 8" and "Di 8", for the picker's button the moment it is picked
	Link     bool          // has menus
	Selected bool          // the day shown
}

// buildCalendar lays out the days with menus (sorted, YYYY-MM-DD) as whole weeks for the day
// picker, with selected marked.
func buildCalendar(dates []string, selected string, zone *time.Location) calendar {
	if len(dates) == 0 {
		return calendar{}
	}
	first, _ := time.ParseInLocation(time.DateOnly, dates[0], zone)
	last, _ := time.ParseInLocation(time.DateOnly, dates[len(dates)-1], zone)
	var c calendar
	c.Month = dated(both(monthSpan("en", first, last), monthSpan("de", first, last)), both(isoMonthSpan(first, last), ""))
	monday := time.Date(2024, 1, 1, 12, 0, 0, 0, zone) // a Monday
	for i := range 7 {
		d := monday.AddDate(0, 0, i)
		c.Weekdays = append(c.Weekdays, weekdayHead{
			Initial: both(weekdaysInitial["en"][i], weekdaysInitial["de"][i]),
			Name:    both(weekdaysLong["en"][d.Weekday()], weekdaysLong["de"][d.Weekday()]),
		})
	}
	// From the Monday on or before the first day to the Sunday on or after the last. Noon
	// keeps the steps of a day clear of daylight saving changes.
	start := time.Date(first.Year(), first.Month(), first.Day(), 12, 0, 0, 0, zone)
	start = start.AddDate(0, 0, -((int(start.Weekday()) + 6) % 7))
	has := make(map[string]bool, len(dates))
	for _, d := range dates {
		has[d] = true
	}
	for d := start; ; d = d.AddDate(0, 0, 7) {
		if d.Format(time.DateOnly) > dates[len(dates)-1] {
			break
		}
		week := make([]calendarDay, 7)
		for i := range week {
			day := d.AddDate(0, 0, i)
			key := day.Format(time.DateOnly)
			week[i] = calendarDay{
				Date: key, Day: day.Day(), Name: both(longDay("en", day), longDay("de", day)),
				Short: [2]string{shortDay("en", day), shortDay("de", day)},
				Link:  has[key], Selected: key == selected,
			}
		}
		c.Weeks = append(c.Weeks, week)
	}
	return c
}

// isoMonthSpan is monthSpan in ISO 8601: "2026-12", or "2026-12 – 2027-01".
func isoMonthSpan(first, last time.Time) string {
	from, to := first.Format("2006-01"), last.Format("2006-01")
	if from == to {
		return from
	}
	return from + " – " + to
}

// monthSpan names the month of first, or both months when last is in a later one.
func monthSpan(lang string, first, last time.Time) string {
	from, to := months[lang][first.Month()-1], months[lang][last.Month()-1]
	if from == to {
		return from
	}
	return from + " – " + to
}
