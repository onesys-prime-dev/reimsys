import { useState } from 'react';
import { needsDoctor, type ChargePlace } from '@reimsys/shared';
import { Combo } from './Combo';

export interface ChargeEntry extends ChargePlace { id: number; name: string }

const NOWHERE = 'No location listed';
const locationKey = (p: ChargePlace) => p.location.toLowerCase();
const hospitalKey = (p: ChargePlace) => JSON.stringify([p.location.toLowerCase(), p.hospital.toLowerCase()]);
const byName = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);

/**
 * "Where to charge": Location, then Hospital or company, then Doctor, each narrowing the next. The answer is one entry of the list.
 * `kept` is the place a receipt that was already sent has: it may stay as it is, even without a doctor.
 */
export function ChargePicker({ entries, loaded, value, onChange, kept, error }: {
  entries: ChargeEntry[]; loaded: boolean; value: string; onChange: (id: string) => void; kept?: { id: number; name: string } | null; error?: string;
}) {
  const chosen = entries.find((e) => String(e.id) === value) ?? null;
  // What is picked so far while there is no answer yet.
  const [pickedLocation, setPickedLocation] = useState<string | null>(null);
  const [pickedHospital, setPickedHospital] = useState<string | null>(null);
  const location = chosen ? locationKey(chosen) : pickedLocation;
  const doctorsOf = (key: string) => entries.filter((e) => e.doctor && hospitalKey(e) === key);
  const hospital = chosen ? hospitalKey(chosen) : pickedHospital && doctorsOf(pickedHospital).length ? pickedHospital : null;
  const doctors = hospital ? doctorsOf(hospital).map((e) => ({ value: String(e.id), label: e.doctor })).sort(byName) : [];

  const locations = [...new Map(entries.map((e) => [locationKey(e), { value: locationKey(e), label: e.location || NOWHERE }])).values()]
    .sort((a, b) => Number(!a.value) - Number(!b.value) || byName(a, b));
  const hospitals = [...new Map(entries.filter((e) => location === null || locationKey(e) === location)
    .map((e) => [hospitalKey(e), { value: hospitalKey(e), label: e.hospital, sub: location === null ? e.location || undefined : undefined }])).values()]
    .sort(byName);

  const chooseLocation = (key: string | null) => {
    setPickedLocation(key);
    if (hospital && (key === null || (JSON.parse(hospital) as string[])[0] !== key)) { setPickedHospital(null); onChange(''); }
    else if (hospital) setPickedHospital(hospital);
  };
  const chooseHospital = (key: string | null) => {
    setPickedHospital(key);
    if (key === null) { setPickedLocation(location); onChange(''); return; }
    const rows = entries.filter((e) => hospitalKey(e) === key);
    setPickedLocation(locationKey(rows[0]!));
    // With doctors listed, the answer waits for the doctor.
    onChange(rows.some((e) => e.doctor) ? '' : String(rows[0]!.id));
  };
  const chooseDoctor = (id: string | null) => { setPickedHospital(hospital); setPickedLocation(location); onChange(id ?? ''); };

  const isKept = !!kept && value === String(kept.id);
  const doctorWanted = doctors.length > 0 && !chosen?.doctor && !isKept;
  const gone = loaded && !!value && !chosen;

  return (
    <div className="full" role="group" aria-labelledby="charge-q">
      <div className="q" id="charge-q">Choose where to charge <i>*</i></div>
      {gone && <p className="muted" style={{ marginTop: 0 }}>Now charged to <b>{kept?.name ?? 'a place no longer in the list'}</b>, which is no longer offered. Choose below only to change it.</p>}
      <div className="charge">
        {locations.some((l) => l.value) && <Combo label="Location" value={location} options={locations} onPick={chooseLocation} />}
        <Combo label="Hospital or company" value={hospital} options={hospitals} onPick={chooseHospital} error={doctorWanted ? undefined : error} />
        {doctors.length > 0 && <Combo label="Doctor" value={chosen?.doctor ? String(chosen.id) : null} options={doctors} onPick={chooseDoctor} error={doctorWanted && error ? 'Choose the doctor.' : undefined} />}
      </div>
      {loaded && !entries.length && <span className="muted">Nothing is listed yet. Ask an administrator to add the places.</span>}
    </div>
  );
}

/** The chosen entry is a hospital on its own although it has doctors: the form is not complete. */
export const doctorMissing = (entries: ChargeEntry[], value: string, kept?: { id: number } | null) => {
  const chosen = entries.find((e) => String(e.id) === value);
  return !!chosen && value !== String(kept?.id) && needsDoctor(chosen, entries);
};
