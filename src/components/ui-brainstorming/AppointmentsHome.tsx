import type { CSSProperties } from 'react';
import { CalendarDays, ChevronRight } from 'lucide-react';
import {
  DEFAULT_APPOINTMENT,
  DEFAULT_DAY_ID,
  WEEK_DAYS,
  splitVisitReason,
  type FieldAppointment,
  type WeekDayOption,
} from './visitCaseHelpers';

export {
  DEFAULT_APPOINTMENT,
  DEFAULT_DAY_ID,
  WEEK_DAYS,
  splitVisitReason,
  type FieldAppointment,
  type WeekDayOption,
};

export function AppointmentsHome({
  openCountByAppointmentId,
  completedAppointmentIds,
  selectedDayId,
  onSelectDay,
  onOpenAppointment,
  onOpenExampleVisit,
}: {
  /** Live open checklist items for appointments already loaded; replaces planned status chip. */
  openCountByAppointmentId?: Record<string, number>;
  completedAppointmentIds?: string[];
  sourceBadgeLabel?: string;
  selectedDayId: string;
  onSelectDay: (dayId: string) => void;
  onOpenAppointment: (appointment: FieldAppointment) => void;
  onOpenExampleVisit: () => void;
}) {
  const activeDay = WEEK_DAYS.find((day) => day.id === selectedDayId) ?? WEEK_DAYS[5];
  const activeIndex = WEEK_DAYS.indexOf(activeDay);
  const isToday = activeDay.id === DEFAULT_DAY_ID;

  return (
    <>
      <div className="ap-dark-header ap-appointments-header">
        <header className="ap-topbar">
          <span className="ap-logo">APHAN</span>
        </header>

        <div className="ap-title-text ap-appointments-title">
          <h1>{isToday ? 'Heutige Termine' : 'Termine'}</h1>
          <p>{activeDay.fullDateLabel}</p>
        </div>

        <nav
          className="ap-week-strip"
          aria-label="Wochentage"
          style={{ '--ap-day-index': activeIndex } as CSSProperties}
        >
          <span className="ap-week-indicator" aria-hidden="true" />
          {WEEK_DAYS.map((day) => {
            const isActive = day.id === activeDay.id;
            const hasAppointments = day.appointments.length > 0;
            return (
              <button
                key={day.id}
                type="button"
                className={`ap-day-btn ${isActive ? 'active' : ''}`}
                aria-pressed={isActive}
                aria-label={`${day.fullDateLabel}${hasAppointments ? `, ${day.appointments.length} Termine` : ''}`}
                onClick={() => onSelectDay(day.id)}
              >
                <span className="ap-day-weekday">{day.weekdayShort}</span>
                <span className="ap-day-num">{day.dayNumber}</span>
                <span
                  className={`ap-day-dot ${hasAppointments ? 'has-events' : ''}`}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </nav>
      </div>

      <div className="ap-sheet ap-appointments-sheet">
        <div className="ap-appointments-body">
          <div className="ap-sheet-grabber" aria-hidden="true" />

          {activeDay.appointments.length > 0 ? (
            <div
              key={activeDay.id}
              className="ap-timeline"
              role="list"
              aria-label="Termine am ausgewählten Tag"
            >
              {activeDay.appointments.map((appt, index) => {
                const isLast = index === activeDay.appointments.length - 1;
                const { kind, status: plannedStatus } = splitVisitReason(appt.visitReason);
                const liveOpen = openCountByAppointmentId?.[appt.id];
                const isCompleted = completedAppointmentIds?.includes(appt.id);
                const status = isCompleted
                  ? 'Abgeschlossen'
                  : liveOpen !== undefined
                    ? liveOpen > 0
                      ? `${liveOpen} offen`
                      : 'Erledigt'
                    : plannedStatus;
                return (
                  <div
                    key={appt.id}
                    className={`ap-timeline-row ${appt.featured ? 'is-featured' : ''}`}
                    role="listitem"
                    style={{ '--ap-row-index': index } as CSSProperties}
                  >
                    <div className="ap-time-col">{appt.time}</div>

                    <div
                      className={`ap-timeline-rail ${isLast ? 'is-last' : ''}`}
                      aria-hidden="true"
                    >
                      <span className="ap-timeline-dot" />
                      {!isLast && <span className="ap-timeline-line" />}
                    </div>

                    <button
                      type="button"
                      className={`ap-appt-card ${appt.featured ? 'featured' : ''}`}
                      onClick={() => onOpenAppointment(appt)}
                    >
                      <span className="ap-appt-card-copy">
                        <strong className="ap-appt-customer">{appt.customerName}</strong>
                        <span className="ap-appt-address">{appt.address}</span>
                        <span className="ap-appt-meta">
                          <span className="ap-appt-scope">{kind}</span>
                          {status && <span className="ap-appt-status">{status}</span>}
                        </span>
                      </span>
                      <ChevronRight size={17} strokeWidth={2.2} className="ap-chevron" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div key={activeDay.id} className="ap-appointments-empty">
              <span className="ap-appointments-empty-icon" aria-hidden="true">
                <CalendarDays size={24} strokeWidth={1.7} />
              </span>
              <strong>Keine Termine an diesem Tag</strong>
              <p>Für {activeDay.fullDateLabel} sind keine Hausbesuche eingetragen.</p>
              <button
                type="button"
                className="ap-light-action"
                onClick={() => onSelectDay(DEFAULT_DAY_ID)}
              >
                Zurück zu Sa 28
              </button>
            </div>
          )}
        </div>

        <div className="ap-appointments-footer">
          <button type="button" className="ap-example-link" onClick={onOpenExampleVisit}>
            Beispielbesuch öffnen
          </button>
        </div>
      </div>
    </>
  );
}
