interface MyStackProps {
  readonly bucketName: string;
  readonly retentionDays?: number;
  readonly lambda?: string;
}

class MyStack extends cdk.Stack {
  constructor(scope: cdk.Construct, id: string, props: MyStackProps) {
    super(scope, id, props);

    console.log(props.bucketName);
    console.log(props.lambda);
  }
}
