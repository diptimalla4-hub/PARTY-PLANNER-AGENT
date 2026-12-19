function normalize(value) {
  return (value || '').toLocaleLowerCase().replace(/[^a-z0-9]/g, '');
}

export function matchVenueContact(venue, contacts = []) {
  const venueNames = [venue.name, venue.contactName]
    .map(normalize)
    .filter((name) => name.length >= 4);
  const venuePhone = normalize(venue.phone);

  for (const contact of contacts) {
    const contactValues = [contact.name, contact.phone, contact.email].map(normalize);
    const nameMatch = venueNames.some((name) =>
      contactValues.some((value) => value.includes(name) || name.includes(value) && value.length >= 4),
    );
    const phoneMatch = venuePhone && contactValues.includes(venuePhone);
    if (nameMatch || phoneMatch) {
      return {
        contact: { ...contact },
        reason: phoneMatch ? 'Phone number matches the venue listing.' : 'Contact details match the venue or manager name.',
      };
    }
  }
  return null;
}
