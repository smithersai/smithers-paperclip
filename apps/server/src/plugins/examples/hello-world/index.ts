type GreetArgs = {
  name: string;
};

export async function greet(args: GreetArgs) {
  const name = args.name.trim() || "world";
  return {
    message: `Hello, ${name}!`,
  };
}

export default {
  "hello.greet": greet,
};
