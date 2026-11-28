import type { CSSProperties } from 'react';
import { CalendarDays, ChevronRight } from 'lucide-react';
import type { VisitScopeTag } from './brainstormingData';

export type FieldAppointment = {
  id: string;
  customerName: string;
  address: string;
  visitReason: string;
  scopes: VisitScopeTag[];
  time: string;
  featured?: boolean;
};

export type WeekDayOption = {
  id: string;
  weekdayShort: string;
  dayNumber: string;
  fullDateLabel: string;
  appointments: FieldAppointment[];
};

export const DEFAULT_APPOINTMENT: FieldAppointment = {
  id: 'appt-berger',
  time: '10:30',
  customerName: 'Frau Berger',
  address: 'Lindenstraße 12',
  visitReason: 'Bestandsaufnahme · 3 offen',
  scopes: ['solar', 'heatpump'],
  featured: true,
};

export const WEEK_DAYS: WeekDayOption[] = [
  {
    id: 'mo-23',
    weekdayShort: 'Mo',
    dayNumber: '23',
    fullDateLabel: 'Montag, 23. November',
    appointments: [],
  },
  {
    id: 'di-24',
    weekdayShort: 'Di',
    dayNumber: '24',
    fullDateLabel: 'Dienstag, 24. November',
    appointments: [],
  },
  {
    id: 'mi-25',
    weekdayShort: 'Mi',
    dayNumber: '25',
    fullDateLabel: 'Mittwoch, 25. November',
    appointments: [],
  },
  {
    id: 'do-26',
    weekdayShort: 'Do',
    dayNumber: '26',
    fullDateLabel: 'Donnerstag, 26. November',
    appointments: [],
  },
  {
    id: 'fr-27',
    weekdayShort: 'Fr',
    dayNumber: '27',
    fullDateLabel: 'Freitag, 27. November',
    appointments: [],
  },
  {
    id: 'sa-28',
    weekdayShort: 'Sa',
    dayNumber: '28',
    fullDateLabel: 'Samstag, 28. November',
    appointments: [
      DEFAULT_APPOINTMENT,
      {
        id: 'appt-weber',
        time: '13:00',
        customerName: 'Herr Weber',
        address: 'Gartenweg 8',
        visitReason: 'Erstbegehung · Geplant',
        scopes: ['solar'],
      },
    ],
  },
  {
    id: 'so-29',
    weekdayShort: 'So',
    dayNumber: '29',
    fullDateLabel: 'Sonntag, 29. November',
    appointments: [],
  },
];

export const DEFAULT_DAY_ID = 'sa-28';

/** Splits "Bestandsaufnahme · 3 offen" into the visit type and its status chip. */
export function splitVisitReason(visitReason: string): { kind: string; status?: string } {
  const separatorIndex = visitReason.lastIndexOf(' · ');
  if (separatorIndex === -1) return { kind: visitReason };
  return {
    kind: visitReason.slice(0, separatorIndex),
    status: visitReason.slice(separatorIndex + 3),
  };
}

export function AppointmentsHome({
  openCountByAppointmentId,
  selectedDayId,
  onSelectDay,
  onOpenAppointment,
  onOpenExampleVisit,
}: {
  /** Live open checklist items per appointment; replaces a static "N offen" status. */
  openCountByAppointmentId?: Record<string, number>;
  selectedDayId: string;
  onSelectDay: (dayId: string) => void;
  onOpenAppointment: (appointment: FieldAppointment) => void;
  onOpenExampleVisit: () => void;
}) {
  const activeDay = WEEK_DAYS.find((day) => day.id === selectedDayId) ?? WEEK_DAYS[5];
  const activeIndex = WEEK_DAYS.indexOf(activeDay);

  return (
    <>
      <div className="ap-dark-header ap-appointments-header">
        <header className="ap-topbar">
          <span className="ap-logo">APHAN</span>
          <span className="ap-toolbar-badge">Beispielfall</span>
        </header>

        <div className="ap-title-text ap-appointments-title">
          <h1>Heutige Termine</h1>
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
                const status =
                  plannedStatus?.endsWith('offen') && liveOpen !== undefined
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
