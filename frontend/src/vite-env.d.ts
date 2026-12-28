// Vite liefert für „?worker&url“ die Adresse der gebündelten Worker-Datei
declare module "*?worker&url" {
  const url: string;
  export default url;
}
