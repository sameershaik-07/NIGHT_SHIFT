export function status() {
  return { status: "fixed", updatedBy: "crash-demo" };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(status().status);
}
