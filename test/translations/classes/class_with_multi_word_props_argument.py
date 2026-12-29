class MyStack(cdk.Stack):
    def __init__(self, scope, id, *, bucket_name, retention_days=None, lambda_=None):
        super().__init__(scope, id, bucket_name=bucket_name, retention_days=retention_days, lambda_=lambda_)

        print(bucket_name)
        print(lambda_)
