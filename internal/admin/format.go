package admin

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"mensaplan/internal/monitor"
)

// This file writes numbers and times as text.

func sum(xs []int) int {
	n := 0
	for _, x := range xs {
		n += x
	}
	return n
}

// percentile returns the upper bound of the histogram bucket the q-th request falls in, in
// milliseconds, or false without requests. Requests slower than the last bound count as twice
// that bound.
func percentile(h monitor.Histogram, q float64) (float64, bool) {
	n := sum(h[:])
	if n == 0 {
		return 0, false
	}
	need := int(float64(n)*q + 0.999999)
	seen := 0
	for i, c := range h {
		seen += c
		if seen >= need {
			if i < len(monitor.LatencyBounds) {
				return monitor.LatencyBounds[i], true
			}
			break
		}
	}
	return 2 * monitor.LatencyBounds[len(monitor.LatencyBounds)-1], true
}

// changed compares a number with the one before it.
func changed(now, before int) change {
	if before == 0 {
		return change{}
	}
	percent := math.Round((float64(now)/float64(before) - 1) * 100)
	c := change{Text: signed(percent) + "%"}
	switch {
	case percent > 0:
		c.Class = "up"
	case percent < 0:
		c.Class = "down"
	}
	return c
}

// signed writes a whole number with its sign: "+12", "−4" (a minus sign), "±0".
func signed(v float64) string {
	switch {
	case v > 0:
		return "+" + strconv.FormatFloat(v, 'f', 0, 64)
	case v < 0:
		return "−" + strconv.FormatFloat(-v, 'f', 0, 64)
	}
	return "±0"
}

// count writes a whole number with thin spaces between thousands: 12 345.
func count(n int) string {
	s := strconv.Itoa(n)
	if n < 10000 {
		return s
	}
	var b strings.Builder
	for i, r := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteString(" ")
		}
		b.WriteRune(r)
	}
	return b.String()
}

func ms(v float64) string {
	if v >= 1000 {
		return strconv.FormatFloat(v/1000, 'f', -1, 64) + " s"
	}
	return strconv.FormatFloat(v, 'f', -1, 64) + " ms"
}

func mib(v float64) string {
	return strconv.FormatFloat(v/(1<<20), 'f', 0, 64) + " MiB"
}

// duration writes a duration short: "45 s", "12 min", "3 h 5 min", "2 d 4 h".
func duration(d time.Duration) string {
	switch {
	case d < time.Minute:
		return strconv.Itoa(int(d.Seconds())) + " s"
	case d < time.Hour:
		return strconv.Itoa(int(d.Minutes())) + " min"
	case d < 48*time.Hour:
		return fmt.Sprintf("%d h %d min", int(d.Hours()), int(d.Minutes())%60)
	}
	return fmt.Sprintf("%d d %d h", int(d.Hours())/24, int(d.Hours())%24)
}

// when writes a time, with the day only if it isn't today.
func when(t, now time.Time) string {
	if t.Format(time.DateOnly) == now.Format(time.DateOnly) {
		return t.Format("15:04:05")
	}
	return t.Format("Mon 02.01. 15:04")
}
